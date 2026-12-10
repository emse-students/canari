import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
}));
vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));

import { SvelteMap } from 'svelte/reactivity';
import { inviteMembersToGroup } from './groupCreation';
import {
  resetOwnMembershipCommitForTest,
  untilOwnMembershipCommitSettled,
} from './ownMembershipCommit';

afterEach(() => resetOwnMembershipCommitForTest());

/** Whether a promise has settled, read after the microtask queue drained. */
async function settled(p: Promise<void>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return done;
}

describe('an invitation holds its group against call signals until it ends', () => {
  it('a call set up while the Add is still being built waits for the Add, however it ends', async () => {
    // The 2026-12-10 reproduction: the dialog had closed, the commit was not built yet, and a call
    // dialled then sealed its invite at the epoch before the Add.
    let releaseRegister!: () => void;
    const mlsService = {
      registerMember: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseRegister = resolve;
          })
      ),
      fetchUserDevices: vi.fn(async () => []),
      getDeviceId: vi.fn(() => 'dev-1'),
    };
    const invitation = inviteMembersToGroup(
      ['bob'],
      { id: 'group-1', name: 'g', conversationType: 'group' } as never,
      {
        mlsService: mlsService as never,
        storage: null,
        userId: 'alice',
        deviceKeyB64: 'k',
        historyBaseUrl: 'https://example.invalid',
        conversations: new SvelteMap(),
        selectConversation: vi.fn(),
        saveConversation: vi.fn(async () => {}),
        log: vi.fn(),
      } as never
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mlsService.registerMember).toHaveBeenCalled();
    const call = untilOwnMembershipCommitSettled('group-1');
    expect(await settled(call)).toBe(false);
    releaseRegister();
    await invitation;
    expect(await settled(call)).toBe(true);
  });

  it('lowers the hold when the Add throws, so a call is never parked behind a failed invitation', async () => {
    const mlsService = {
      registerMember: vi.fn(async () => {
        throw new Error('registerMember refused');
      }),
      fetchUserDevices: vi.fn(async () => []),
      getDeviceId: vi.fn(() => 'dev-1'),
    };
    await inviteMembersToGroup(
      ['bob'],
      { id: 'group-2', name: 'g', conversationType: 'group' } as never,
      {
        mlsService: mlsService as never,
        storage: null,
        userId: 'alice',
        deviceKeyB64: 'k',
        historyBaseUrl: 'https://example.invalid',
        conversations: new SvelteMap(),
        selectConversation: vi.fn(),
        saveConversation: vi.fn(async () => {}),
        log: vi.fn(),
      } as never
    );
    expect(mlsService.registerMember).toHaveBeenCalled();
    expect(await settled(untilOwnMembershipCommitSettled('group-2'))).toBe(true);
  });
});
