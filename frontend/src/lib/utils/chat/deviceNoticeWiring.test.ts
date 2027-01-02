// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import type { DeviceSignatureKeys } from '$lib/mls-client/deviceKeyPackage';
import type { DeviceEvent } from '$lib/mls-client/deviceTrust';
import type { Conversation } from '$lib/types';
import {
  resetReportedUninvitedEntries,
  setUninvitedEntryReporter,
} from '$lib/mls-client/uninvitedEntry';
import {
  BASELINE_PENDING_ACCUSE_AFTER,
  baselineOwnDeviceFingerprints,
  dropAlertsOfRevokedDevices,
  keyAgeOf,
  ownEnrolledAtOf,
  unregisterDeviceNotices,
  registerDeviceNotices,
} from './deviceNoticeWiring';
import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { pendingDeviceNotices } from './deviceNotices.svelte';
import { ownKeyStatus, pendingBaselineDevices } from './ownDeviceFingerprints';
import { keyFingerprintOf } from '$lib/mls-client/deviceTrust';

// Writing a line resolves display names, which would ask the server.
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: async () => (id: string) => id,
}));

/** The key [1, 2, 3] and its fingerprint (`mls-core/tests/fixtures/key_fingerprints.json`). */
const KEY = new Uint8Array([1, 2, 3]);
const FP = '039058c6f2c0cb49';

function mlsAnswering(answer: DeviceSignatureKeys) {
  return {
    fetchDeviceSignatureKeys: vi.fn(async () => answer),
  } as unknown as IMlsService;
}

describe('keyAgeOf - the server first sight of the key an event names', () => {
  it('is dated when the history recorded that key', async () => {
    const mls = mlsAnswering({
      kind: 'keys',
      keys: [KEY],
      firstSeen: [{ key: KEY, firstSeenAt: 42 }],
    });
    await expect(keyAgeOf(mls, 'bob', 'web-2', FP)).resolves.toEqual({ kind: 'dated', at: 42 });
  });

  it('is before-history when the server LISTS the key with no date for it', async () => {
    const mls = mlsAnswering({ kind: 'keys', keys: [KEY], firstSeen: [] });
    await expect(keyAgeOf(mls, 'bob', 'web-2', FP)).resolves.toEqual({
      kind: 'before-history',
    });
  });

  it('is unknown - read as new - when the server leaves the key out, or sends no ages at all', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      keyAgeOf(mlsAnswering({ kind: 'keys', keys: [], firstSeen: [] }), 'bob', 'web-2', FP)
    ).resolves.toEqual({ kind: 'unknown' });
    await expect(
      keyAgeOf(mlsAnswering({ kind: 'keys', keys: [KEY] }), 'bob', 'web-2', FP)
    ).resolves.toEqual({ kind: 'unknown' });
    warn.mockRestore();
  });

  it('is unanswered when the server could not be asked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      keyAgeOf(mlsAnswering({ kind: 'unanswered', detail: 'HTTP 502' }), 'bob', 'web-2', FP)
    ).resolves.toEqual({ kind: 'unanswered' });
    warn.mockRestore();
  });
});

describe('ownEnrolledAtOf - when this device enrolled, as the server saw it', () => {
  it('is the first sight of its oldest dated key', async () => {
    const mls = mlsAnswering({
      kind: 'keys',
      keys: [KEY],
      firstSeen: [
        { key: KEY, firstSeenAt: 50 },
        { key: new Uint8Array([9]), firstSeenAt: 70 },
      ],
    });
    await expect(ownEnrolledAtOf(mls, 'alice', 'phone-a')).resolves.toBe(50);
  });

  it('is null with no dated key, and unanswered when the server was not reached', async () => {
    await expect(
      ownEnrolledAtOf(mlsAnswering({ kind: 'keys', keys: [KEY], firstSeen: [] }), 'a', 'd')
    ).resolves.toBeNull();
    await expect(
      ownEnrolledAtOf(mlsAnswering({ kind: 'unanswered', detail: 'x' }), 'a', 'd')
    ).resolves.toBe('unanswered');
  });
});

describe('unregisterDeviceNotices - sign-out', () => {
  it('stops consuming device events, so they stay in the MLS state for the next account', () => {
    const setDeviceEventConsumer = vi.fn();
    const mls = {
      setDeviceEventConsumer,
      listUserDevices: vi.fn(async () => []),
      fetchDeviceSignatureKeys: vi.fn(async () => ({ kind: 'unanswered', detail: 'x' })),
    } as unknown as IMlsService;
    registerDeviceNotices(mls, {
      getUserId: () => 'alice',
      getMyDeviceId: () => 'phone-a',
      conversations: new SvelteMap(),
      storedConversation: vi.fn(async () => null),
      addMessageToChat: vi.fn(),
    });
    expect(setDeviceEventConsumer).toHaveBeenLastCalledWith(expect.any(Function));
    unregisterDeviceNotices();
    expect(setDeviceEventConsumer).toHaveBeenLastCalledWith(null);
  });
});

describe('dropAlertsOfRevokedDevices - asked of the signed-in account', () => {
  it("asks the server about each alerted device of THIS account, and drops the revoked one's alert", async () => {
    localStorage.setItem(
      ACCOUNT_KEY.deviceNotices('alice'),
      JSON.stringify({
        pending: [
          { key: 'alice:laptop-9|cc', deviceId: 'laptop-9', at: 1 },
          { key: 'alice:tablet-3|dd', deviceId: 'tablet-3', at: 2 },
        ],
      })
    );
    const isDeviceRevoked = vi.fn(async (_u: string, d: string) => d === 'laptop-9');
    const mls = {
      setDeviceEventConsumer: vi.fn(),
      listUserDevices: vi.fn(async () => []),
      fetchDeviceSignatureKeys: vi.fn(async () => ({ kind: 'unanswered', detail: 'x' })),
      isDeviceRevoked,
    } as unknown as IMlsService;
    registerDeviceNotices(mls, {
      getUserId: () => 'alice',
      getMyDeviceId: () => 'phone-a',
      conversations: new SvelteMap(),
      storedConversation: vi.fn(async () => null),
      addMessageToChat: vi.fn(),
    });

    await dropAlertsOfRevokedDevices();

    expect(isDeviceRevoked.mock.calls.map((c) => c[0])).toEqual(['alice', 'alice']);
    expect(pendingDeviceNotices().map((n) => n.deviceId)).toEqual(['tablet-3']);
    unregisterDeviceNotices();
    localStorage.clear();
  });

  it('a check asked BEFORE the account registers is owed and runs at registration', async () => {
    unregisterDeviceNotices();
    localStorage.setItem(
      ACCOUNT_KEY.deviceNotices('alice'),
      JSON.stringify({ pending: [{ key: 'alice:laptop-9|cc', deviceId: 'laptop-9', at: 1 }] })
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await dropAlertsOfRevokedDevices();
    // The expected path on a cold start: said as a decision, never as a warning.
    expect(log.mock.calls.some((c) => String(c[0]).includes('deferred'))).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    log.mockRestore();

    const isDeviceRevoked = vi.fn(async () => true);
    const mls = {
      setDeviceEventConsumer: vi.fn(),
      listUserDevices: vi.fn(async () => []),
      fetchDeviceSignatureKeys: vi.fn(async () => ({ kind: 'unanswered', detail: 'x' })),
      isDeviceRevoked,
    } as unknown as IMlsService;
    registerDeviceNotices(mls, {
      getUserId: () => 'alice',
      getMyDeviceId: () => 'phone-a',
      conversations: new SvelteMap(),
      storedConversation: vi.fn(async () => null),
      addMessageToChat: vi.fn(),
    });
    await vi.waitFor(() => expect(pendingDeviceNotices()).toEqual([]));
    expect(isDeviceRevoked).toHaveBeenCalledTimes(1);
    unregisterDeviceNotices();
    localStorage.clear();
  });

  it('an owed check does not leak across an account switch', async () => {
    unregisterDeviceNotices();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await dropAlertsOfRevokedDevices();
    unregisterDeviceNotices();
    localStorage.setItem(
      ACCOUNT_KEY.deviceNotices('bob'),
      JSON.stringify({ pending: [{ key: 'bob:laptop-9|cc', deviceId: 'laptop-9', at: 1 }] })
    );
    const isDeviceRevoked = vi.fn(async () => true);
    registerDeviceNotices(
      {
        setDeviceEventConsumer: vi.fn(),
        listUserDevices: vi.fn(async () => []),
        fetchDeviceSignatureKeys: vi.fn(async () => ({ kind: 'unanswered', detail: 'x' })),
        isDeviceRevoked,
      } as unknown as IMlsService,
      {
        getUserId: () => 'bob',
        getMyDeviceId: () => 'phone-b',
        conversations: new SvelteMap(),
        storedConversation: vi.fn(async () => null),
        addMessageToChat: vi.fn(),
      }
    );
    await Promise.resolve();
    expect(isDeviceRevoked).not.toHaveBeenCalled();
    expect(pendingDeviceNotices().map((n) => n.deviceId)).toEqual(['laptop-9']);
    unregisterDeviceNotices();
    vi.restoreAllMocks();
    localStorage.clear();
  });
});

// THE OWNER'S RULE (2026-11-14): the DEVICE decides whether an entrant is a member coming back. A
// delivery service that seats the entrant on the roster it serves - as a server that let an outsider
// in would - changes nothing: the roster is never read, and with no sighting on this device the entry
// is a NOT PROVEN `new-person`, written and reported.
describe('registerDeviceNotices - an uninvited entry is decided on the device, never by the roster', () => {
  it('the roster seats the entrant, the device holds no evidence: `new-person`, roster never read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reporter = vi.fn(async () => {});
    resetReportedUninvitedEntries();
    setUninvitedEntryReporter(reporter);
    let consume: ((events: DeviceEvent[]) => Promise<unknown>) | null = null;
    const getGroupRosters = vi.fn(async () => ({
      rosters: new Map([['group-1', ['alice', 'mallory']]]),
      refused: new Set<string>(),
      revoked: new Map<string, string[]>(),
      awaiting: new Map<string, string[]>(),
      departed: new Map(),
    }));
    const membershipEvidence = vi.fn(async () => ({ firstSeenEpoch: null, watchedFromEpoch: 3 }));
    const mls = {
      setDeviceEventConsumer: vi.fn((c: typeof consume) => {
        consume = c;
      }),
      listUserDevices: vi.fn(async () => []),
      fetchDeviceSignatureKeys: vi.fn(async () => ({ kind: 'unanswered', detail: 'x' })),
      isDistributionGroup: () => false,
      getLocalGroups: () => ['group-1'],
      heldGroupsKnown: () => true,
      getGroupMemberIdentities: vi.fn(async () => ['alice:phone-a', 'mallory:dev1']),
      commitAcceptedAt: vi.fn(async () => ({ kind: 'at', at: 1_000 })),
      getGroupRosters,
      membershipEvidence,
    } as unknown as IMlsService;
    const addMessageToChat = vi.fn();
    registerDeviceNotices(mls, {
      getUserId: () => 'alice',
      getMyDeviceId: () => 'phone-a',
      conversations: new SvelteMap([
        ['group-1', { conversationType: 'group', messages: [] } as unknown as Conversation],
      ]),
      storedConversation: vi.fn(async () => null),
      addMessageToChat,
    });

    await consume!([
      {
        groupId: 'group-1',
        epoch: 5,
        identity: 'mallory:dev1',
        keyFingerprint: '00ff',
        trust: 'first-sight',
        addedBy: 'mallory:dev1',
        memberAlreadyPresent: false,
      },
    ]);

    expect(membershipEvidence).toHaveBeenCalledWith('group-1', 'mallory');
    expect(getGroupRosters).not.toHaveBeenCalled();
    expect(reporter).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'new-person', watchedFromEpoch: 3 })
    );
    expect(addMessageToChat).toHaveBeenCalled();
    unregisterDeviceNotices();
    setUninvitedEntryReporter(null);
    localStorage.clear();
    error.mockRestore();
    warn.mockRestore();
  });
});

describe('baselineOwnDeviceFingerprints - the local record, taken once', () => {
  const KEY2 = new Uint8Array([9]);
  const mlsWith = (
    answers: Record<string, DeviceSignatureKeys>,
    extra: Partial<Record<string, unknown>> = {}
  ) =>
    ({
      listUserDevices: vi.fn(async () =>
        ['phone-a', 'laptop-9', 'tablet-3']
          .filter((d) => d in answers || d === 'phone-a')
          .map((deviceId) => ({ deviceId }))
      ),
      fetchDeviceSignatureKeys: vi.fn(
        async (_u: string, d: string) => answers[d] ?? { kind: 'unanswered', detail: 'none' }
      ),
      heldGroupsKnown: () => true,
      getLocalGroups: () => ['g1'],
      getGroupMemberIdentities: vi.fn(async () => ['alice:phone-a', 'alice:idle-5']),
      // The tree holds idle-5's leaf key: the baseline reads it here, not from the server.
      memberSignatureKey: vi.fn(async () => KEY2),
      ...extra,
    }) as unknown as IMlsService;
  const down: DeviceSignatureKeys = { kind: 'unanswered', detail: 'HTTP 503' };

  it("keeps every OTHER device's keys, including a device only this device's trees name, then never re-seeds", async () => {
    localStorage.clear();
    const mls = mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] } });
    await baselineOwnDeviceFingerprints(mls, 'alice', 'phone-a');
    // idle-5 was never asked of the server: its key came from the local tree.
    expect(mls.fetchDeviceSignatureKeys).not.toHaveBeenCalledWith('alice', 'idle-5');
    expect(ownKeyStatus('alice', `alice:laptop-9|${FP}`)).toBe('known');
    expect(ownKeyStatus('alice', 'alice:idle-5|' + (await keyFingerprintOf(KEY2)))).toBe('known');
    const second = mlsWith({ 'laptop-9': { kind: 'keys', keys: [new Uint8Array([7])] } });
    await baselineOwnDeviceFingerprints(second, 'alice', 'phone-a');
    expect(second.listUserDevices).not.toHaveBeenCalled();
  });

  it('a device the server fails does not keep the account unbaselined: it is pending, and taken at its first answer', async () => {
    localStorage.clear();
    await baselineOwnDeviceFingerprints(
      mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] }, 'tablet-3': down }),
      'alice',
      'phone-a'
    );
    expect(ownKeyStatus('alice', `alice:laptop-9|${FP}`)).toBe('known');
    expect(ownKeyStatus('alice', 'alice:tablet-3|aa')).toBe('pending');
    expect(ownKeyStatus('alice', 'alice:evil-1|aa')).toBe('unknown');
    await baselineOwnDeviceFingerprints(
      mlsWith({
        'laptop-9': { kind: 'keys', keys: [KEY] },
        'tablet-3': { kind: 'keys', keys: [KEY2] },
      }),
      'alice',
      'phone-a'
    );
    expect(ownKeyStatus('alice', 'alice:tablet-3|' + (await keyFingerprintOf(KEY2)))).toBe('known');
  });

  it('accuses a device still unanswered after the limit once, at warn', async () => {
    localStorage.clear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mls = mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] }, 'tablet-3': down });
    await baselineOwnDeviceFingerprints(mls, 'alice', 'phone-a');
    for (let i = 0; i < BASELINE_PENDING_ACCUSE_AFTER + 2; i++) {
      await baselineOwnDeviceFingerprints(mls, 'alice', 'phone-a');
    }
    const accusations = warn.mock.calls.filter((c) => String(c[0]).includes('never kept here'));
    warn.mockRestore();
    expect(accusations).toHaveLength(1);
  });

  it('writes nothing when the account changed during the pass', async () => {
    localStorage.clear();
    await baselineOwnDeviceFingerprints(
      mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] } }),
      'alice',
      'phone-a',
      () => false
    );
    expect(ownKeyStatus('alice', `alice:laptop-9|${FP}`)).toBe('unbaselined');
  });

  it('a device listed AFTER the baseline and unanswered at every registration stays unknown, never pending', async () => {
    localStorage.clear();
    await baselineOwnDeviceFingerprints(
      mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] } }),
      'alice',
      'phone-a'
    );
    const later = mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] }, 'tablet-3': down });
    for (let i = 0; i < BASELINE_PENDING_ACCUSE_AFTER + 2; i++) {
      await baselineOwnDeviceFingerprints(later, 'alice', 'phone-a');
    }
    expect(ownKeyStatus('alice', 'alice:tablet-3|aa')).toBe('unknown');
    expect(pendingBaselineDevices('alice')).toEqual({});
  });

  it('two baseline passes racing: exactly one writes, the other never re-seeds', async () => {
    localStorage.clear();
    const first = mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] } });
    const second = mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY2] } });
    await Promise.all([
      baselineOwnDeviceFingerprints(first, 'alice', 'phone-a'),
      baselineOwnDeviceFingerprints(second, 'alice', 'phone-a'),
    ]);
    // Which pass finishes first is scheduling; the contract is that the record is written by ONE
    // pass (a synchronous compare-and-set in recordOwnDeviceKeys) and the other never merges in.
    const fpKey = await keyFingerprintOf(KEY);
    const fpKey2 = await keyFingerprintOf(KEY2);
    const statuses = [
      ownKeyStatus('alice', `alice:laptop-9|${fpKey}`),
      ownKeyStatus('alice', `alice:laptop-9|${fpKey2}`),
    ].sort();
    expect(statuses).toEqual(['known', 'unknown']);
  });

  it('an account switch during the retry of pending devices writes nothing', async () => {
    localStorage.clear();
    await baselineOwnDeviceFingerprints(
      mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] }, 'tablet-3': down }),
      'alice',
      'phone-a'
    );
    await baselineOwnDeviceFingerprints(
      mlsWith({
        'laptop-9': { kind: 'keys', keys: [KEY] },
        'tablet-3': { kind: 'keys', keys: [KEY2] },
      }),
      'alice',
      'phone-a',
      () => false
    );
    expect(pendingBaselineDevices('alice')).toEqual({ 'tablet-3': 1 });
    await baselineOwnDeviceFingerprints(
      mlsWith({ 'laptop-9': { kind: 'keys', keys: [KEY] }, 'tablet-3': down }),
      'alice',
      'phone-a',
      () => false
    );
    expect(pendingBaselineDevices('alice'), 'no miss counted either').toEqual({ 'tablet-3': 1 });
  });
});
