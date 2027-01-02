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
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { DeliveryRenewalFailedError } from '$lib/mls-client/mlsDeliveryApi';

/**
 * R-E9: discovery meets a direct conversation whose peer neither the name nor the roster gives, and
 * skips it "to retry next sync" - for ever. Every pass is counted in durable storage where the outcome
 * is known (`ensureConversationForServerGroup`), whoever calls it.
 */
function mls(members: string[], reject: boolean | Error = false): IMlsService {
  return {
    getDeviceId: vi.fn(() => 'dev-1'),
    getLocalGroups: vi.fn(() => []),
    getGroupUserMembers: vi.fn(async () => {
      if (reject) throw reject instanceof Error ? reject : new Error('network down');
      return members.map((userId) => ({ userId }));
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

  it('does not count a pass whose roster read the server never answered, and keeps the count it had', async () => {
    const lonely = mls(['me']);
    await ensureConversationForServerGroup(GROUP, deps(lonely));
    expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(1);

    const down = mls([], true);
    for (let pass = 0; pass < 5; pass += 1) {
      expect(await ensureConversationForServerGroup(GROUP, deps(down))).toBe('peer-unresolved');
    }
    expect(
      readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved'),
      'five transport failures add nothing and end nothing'
    ).toBe(1);

    // The server answers again with a roster naming no one else: that is a pass again.
    await ensureConversationForServerGroup(GROUP, deps(lonely));
    expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(2);
  });

  it('counts a refusal the server ANSWERED (404, 401, another 403) and not a 5xx', async () => {
    for (const [status, code] of [
      [404, null],
      [401, null],
      [403, 'SOMETHING_ELSE'],
    ] as const) {
      localStorage.clear();
      const refused = mls([], new ApiRefusalError(status, code, 'refused'));
      for (let pass = 1; pass <= 3; pass += 1) {
        await ensureConversationForServerGroup(GROUP, deps(refused));
        expect(
          readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved'),
          `a persistent ${status} is a pass the server answered, so it escalates`
        ).toBe(pass);
      }
    }
    localStorage.clear();
    const serverError = mls([], new ApiRefusalError(503, null, 'unavailable'));
    await ensureConversationForServerGroup(GROUP, deps(serverError));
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

/**
 * THE EXIT OF R-E9: a roster ANSWERED in two separate sessions with no peer but this account draws the
 * group as a group. A session is a document, so "the next session" is the stored stamp naming another.
 */
describe('a direct group whose roster names no peer in two sessions is drawn as a group', () => {
  const proofKey = ACCOUNT_KEY.unresolvedPasses('me', `peer-unresolved-session:${GROUP.groupId}`);
  /** Makes the recorded answer belong to an earlier session, as a reload would. */
  const nextSession = () => {
    expect(localStorage.getItem(proofKey)).not.toBeNull();
    localStorage.setItem(proofKey, 'an-earlier-session');
  };

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('waits through any number of passes of one session, then draws on the next one', async () => {
    const lonely = mls(['me']);
    for (let pass = 0; pass < 3; pass += 1) {
      expect(await ensureConversationForServerGroup(GROUP, deps(lonely))).toBe('peer-unresolved');
    }
    nextSession();
    const d = deps(lonely);
    expect(await ensureConversationForServerGroup(GROUP, d)).toBe('created');
    const row = d.conversations.get(GROUP.groupId)!;
    expect(row.conversationType).toBe('group');
    expect(row.neutralPlaceholder, 'a tree holding the peer may still make it a DM').toBe(true);
    expect(localStorage.getItem(proofKey)).toBeNull();
    expect(readUnresolvedPasses('me', GROUP.groupId, 'peer-unresolved')).toBe(0);
  });

  it('feeds the proof with the roster only: no refusal and no unanswered read', async () => {
    const refused = (status: number, origin: 'gateway' | 'edge' = 'gateway') =>
      mls([], new ApiRefusalError(status, null, 'refused', { origin }));
    const silent = [
      mls([], true),
      mls([]),
      refused(503),
      refused(429),
      refused(404),
      refused(403, 'edge'),
      // The auth service down with an expired token: a 401 that says nothing about the group.
      mls([], new DeliveryRenewalFailedError('roster', new TypeError('Failed to fetch'))),
    ];
    for (const service of silent) {
      const d = deps(service);
      expect(await ensureConversationForServerGroup(GROUP, d)).toBe('peer-unresolved');
      expect(localStorage.getItem(proofKey)).toBeNull();
      expect(d.conversations.size).toBe(0);
    }
    // One real answer is recorded; no refusal of a later session completes it.
    await ensureConversationForServerGroup(GROUP, deps(mls(['me'])));
    nextSession();
    for (const service of silent) {
      expect(await ensureConversationForServerGroup(GROUP, deps(service))).toBe('peer-unresolved');
    }
    expect(await ensureConversationForServerGroup(GROUP, deps(mls(['me'])))).toBe('created');
  });

  it('forgets the recorded answer when a pass ends otherwise', async () => {
    const lonely = mls(['me']);
    await ensureConversationForServerGroup(GROUP, deps(lonely));
    await ensureConversationForServerGroup(GROUP, deps(lonely, new Set([GROUP.groupId])));
    expect(localStorage.getItem(proofKey)).toBeNull();
  });

  it('answers not-a-member on the roster 403, and draws nothing in any session', async () => {
    const out = mls([], new ApiRefusalError(403, 'NOT_A_MEMBER', 'no seat'));
    const d = deps(out);
    expect(await ensureConversationForServerGroup(GROUP, d)).toBe('not-a-member');
    expect(await ensureConversationForServerGroup(GROUP, d)).toBe('not-a-member');
    expect(d.conversations.size).toBe(0);
    expect(localStorage.getItem(proofKey)).toBeNull();
  });
});
