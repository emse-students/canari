// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
}));
vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));

import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mlsService';
import { ensureConversationForServerGroup } from './serverGroupConversation';
import { readUnresolvedPasses } from './unresolvedRetries';

/**
 * R-E9: discovery meets a direct conversation whose peer neither the name nor the roster gives, and
 * skips it "to retry next sync" - for ever. Every pass is counted in durable storage where the outcome
 * is known (`ensureConversationForServerGroup`), whoever calls it.
 */
function mls(members: string[], reject = false): IMlsService {
  return {
    getDeviceId: vi.fn(() => 'dev-1'),
    getLocalGroups: vi.fn(() => []),
    getUserGroupMembers: vi.fn(async () => {
      if (reject) throw new Error('network down');
      return members;
    }),
    notifyConversationAvailable: vi.fn(),
  } as unknown as IMlsService;
}

const GROUP = { groupId: 'group-dm-1', name: 'me::me', isGroup: false };

function deps(service: IMlsService, owedExits = new Set<string>()) {
  return {
    mlsService: service,
    userId: 'me',
    conversations: new Map<string, Conversation>(),
    owedExits,
    log: vi.fn(),
  };
}

describe('ensureConversationForServerGroup counts the passes that end peer-unresolved', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('adds one per pass that cannot resolve the peer, and ends the count on any other outcome', async () => {
    const lonely = mls(['me']);
    for (let pass = 1; pass <= 3; pass += 1) {
      expect(await ensureConversationForServerGroup(GROUP, deps(lonely))).toBe('peer-unresolved');
      expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(pass);
    }
    // The group is now on its way out: a different outcome, so the retry the count described is over.
    const outcome = await ensureConversationForServerGroup(
      GROUP,
      deps(lonely, new Set([GROUP.groupId]))
    );
    expect(outcome).toBe('exit-owed');
    expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(0);
  });

  it('counts per group, so one stuck group does not move another', async () => {
    const lonely = mls(['me']);
    await ensureConversationForServerGroup(GROUP, deps(lonely));
    await ensureConversationForServerGroup(GROUP, deps(lonely));
    await ensureConversationForServerGroup({ ...GROUP, groupId: 'group-dm-2' }, deps(lonely));
    expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(2);
    expect(readUnresolvedPasses('me', 'group-dm-2', 'peer-unresolved')).toBe(1);
  });
});
