// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'me' }));
const isBlockedWith = vi.fn<(id: string) => Promise<boolean>>();
vi.mock('$lib/users/blocks', () => ({
  USER_BLOCKED_CODE: 'USER_BLOCKED',
  isBlockedWith: (id: string) => isBlockedWith(id),
}));
const setCommunityNickname = vi.fn();
const listCommunityNicknames = vi.fn();
/** The community's detail: one moderator, minter of the records these tests open. */
const getWorkspaceDetailById = vi.fn();
vi.mock('$lib/services/ChannelService', () => ({
  channelService: {
    setCommunityNickname: (...a: unknown[]) => setCommunityNickname(...a),
    listCommunityNicknames: (...a: unknown[]) => listCommunityNicknames(...a),
    getWorkspaceDetailById: (...a: unknown[]) => getWorkspaceDetailById(...a),
  },
}));

const sealNicknameState = vi.fn();
vi.mock('$lib/utils/graine/stateGestures', () => ({
  sealNicknameState: (...a: unknown[]) => sealNicknameState(...a),
}));

const readOpenedNicknames = vi.fn();
vi.mock('$lib/utils/graine/nicknameReader', () => ({
  readOpenedNicknames: (...a: unknown[]) => readOpenedNicknames(...a),
}));

import {
  applyCommunityNicknameEvent,
  checkReportedNickname,
  loadCommunityNicknames,
  refreshCommunityNicknames,
  refreshMemberNickname,
  saveNickname,
  type NicknamePlace,
} from './nicknameActions';
import {
  forgetCommunityRoster,
  heldCommunityRoster,
  holdCommunityRoster,
  resetCommunityRoster,
} from '$lib/utils/graine/communityRoster';
import {
  forgetNicknameListState,
  resetNicknameListState,
} from '$lib/utils/graine/nicknameListState';
import {
  forgetOpenedNicknames,
  heldOpenedNicknames,
  mergeOpenedNickname,
  holdOpenedNicknames,
  resetOpenedNicknames,
  type OpenedNicknames,
} from '$lib/utils/graine/openedNicknames';
import {
  NICKNAME_CLOCK_SKEW_MS,
  applyNickname,
  boundedNicknameAt,
  communityNicknameScope,
  nicknameEntry,
  nicknameSupersedes,
  resetConversationNicknamesForTests,
} from '$lib/utils/users/conversationNicknames.svelte';

const scope = communityNicknameScope('w1');

beforeEach(() => {
  localStorage.clear();
  resetConversationNicknamesForTests();
  isBlockedWith.mockReset();
  isBlockedWith.mockResolvedValue(false);
  setCommunityNickname.mockReset();
  sealNicknameState.mockReset();
  listCommunityNicknames.mockReset();
  readOpenedNicknames.mockReset();
  getWorkspaceDetailById.mockReset();
  getWorkspaceDetailById.mockResolvedValue({
    members: [
      { userId: 'mod', roleIds: ['r1'] },
      { userId: 'bob', roleIds: [] },
      { userId: 'demoted', roleIds: [] },
    ],
    roles: [{ id: 'r1', name: 'Moderateur', permissions: ['channel.moderate'] }],
  });
  readOpenedNicknames.mockResolvedValue(null);
  resetOpenedNicknames();
  resetNicknameListState();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

function group(send: (u: string, n: string | null, at: number) => Promise<boolean>): NicknamePlace {
  return { kind: 'group', scope: 'g1', send };
}

describe('saveNickname in an MLS room', () => {
  it('queues the frame FIRST, then moves the register with the same instant', async () => {
    const send = vi.fn(async () => true);
    expect(await saveNickname(group(send), 'Me', 'Bob', '  Capitaine ')).toBe('saved');
    const [userId, nickname, at] = send.mock.calls[0] as unknown as [string, string, number];
    expect([userId, nickname]).toEqual(['bob', 'Capitaine']);
    expect(nicknameEntry('g1', 'bob')).toEqual({
      nickname: 'Capitaine',
      setBy: 'me',
      at,
      verified: true,
    });
  });

  it('leaves the register untouched when the queue refuses the frame', async () => {
    expect(
      await saveNickname(
        group(async () => false),
        'me',
        'bob',
        'Capitaine'
      )
    ).toBe('not_queued');
    expect(nicknameEntry('g1', 'bob')).toBeNull();
  });

  it('sends nothing past a block, nor on an unanswered block question', async () => {
    const send = vi.fn(async () => true);
    isBlockedWith.mockResolvedValueOnce(true);
    expect(await saveNickname(group(send), 'me', 'bob', 'X')).toBe('blocked');
    isBlockedWith.mockRejectedValueOnce(new Error('offline'));
    expect(await saveNickname(group(send), 'me', 'bob', 'X')).toBe('failed');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not ask about a block to rename oneself', async () => {
    await saveNickname(
      group(async () => true),
      'me',
      'me',
      'Moi'
    );
    expect(isBlockedWith).not.toHaveBeenCalled();
  });

  it('refuses a value over the profile limit before anything is sent', async () => {
    const send = vi.fn(async () => true);
    expect(await saveNickname(group(send), 'me', 'bob', 'x'.repeat(101))).toBe('too_long');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('saveNickname - a correction is dated to win, and never called saved when it loses', () => {
  const S = 1_800_000_000_000;
  afterEach(() => vi.useRealTimers());

  it('a reset right after a nickname dated at the server time plus the skew wins, here and on a peer', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(S);
    // A peer's frame, dated as far ahead as any server lets one be.
    applyNickname('g1', 'bob', { nickname: 'Gel', setBy: 'ann', at: S + NICKNAME_CLOCK_SKEW_MS });
    const held = nicknameEntry('g1', 'bob')!;
    vi.setSystemTime(S + 1);
    const send = vi.fn(async (_u: string, _n: string | null, _at: number) => true);
    expect(await saveNickname(group(send), 'me', 'bob', '')).toBe('saved');
    const sentAt = send.mock.calls[0][2];
    expect(sentAt).toBe(S + NICKNAME_CLOCK_SKEW_MS + 1);
    expect(nicknameEntry('g1', 'bob')?.nickname).toBeNull();
    // A peer bounds the same frame by its own server time for it - and it wins there too.
    const atPeer = {
      nickname: null,
      setBy: 'me',
      at: boundedNicknameAt(sentAt, S + 1),
      verified: true,
    };
    expect(nicknameSupersedes(atPeer, held)).toBe(true);
  });

  it('sends nothing, and says so, when a held statement outranks any date this change may carry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(S);
    applyNickname('g1', 'bob', {
      nickname: 'Gel',
      setBy: 'zed',
      at: S + 3 * NICKNAME_CLOCK_SKEW_MS,
    });
    const send = vi.fn(async () => true);
    expect(await saveNickname(group(send), 'me', 'bob', 'Autre')).toBe('superseded');
    expect(send).not.toHaveBeenCalled();
    expect(nicknameEntry('g1', 'bob')?.nickname).toBe('Gel');
  });

  it('does not call a change saved when a newer statement landed while it was queued', async () => {
    const send = vi.fn(async (u: string) => {
      applyNickname('g1', u, { nickname: 'Plus tard', setBy: 'ann', at: Date.now() + 60_000 });
      return true;
    });
    expect(await saveNickname(group(send), 'me', 'bob', 'Capitaine')).toBe('superseded');
    expect(nicknameEntry('g1', 'bob')?.nickname).toBe('Plus tard');
  });
});

describe('saveNickname in a community', () => {
  const place = (canModerate: boolean): NicknamePlace => ({
    kind: 'community',
    workspaceId: 'w1',
    canModerate,
  });

  it('writes through the server and takes its answer into the register', async () => {
    setCommunityNickname.mockResolvedValue({
      userId: 'bob',
      nickname: 'Capitaine',
      setBy: 'me',
      at: 42,
      reportSubject: 'row@42',
    });
    expect(await saveNickname(place(true), 'me', 'bob', 'Capitaine')).toBe('saved');
    expect(setCommunityNickname).toHaveBeenCalledWith('w1', 'bob', 'Capitaine');
    expect(nicknameEntry(scope, 'bob')?.reportSubject).toBe('row@42');
  });

  it('seals the nickname beside the plaintext write, from what the server answered', async () => {
    // MUTATION: dropping the call (or sealing the typed text) leaves no sealed record, or the wrong one.
    setCommunityNickname.mockResolvedValue({
      userId: 'bob',
      nickname: 'Capitaine',
      setBy: 'me',
      at: 42,
      rev: 5,
      memberId: 'row1',
      reportSubject: 'row1@42',
    });
    await saveNickname(place(true), 'me', 'bob', '  Capitaine ');
    expect(sealNicknameState).toHaveBeenCalledWith('w1', 'row1', 'Capitaine', 5);
  });

  it('seals nothing when the write is refused', async () => {
    setCommunityNickname.mockRejectedValueOnce(new ApiRefusalError(403, 'USER_BLOCKED', 'no'));
    await saveNickname(place(true), 'me', 'bob', 'X');
    expect(sealNicknameState).not.toHaveBeenCalled();
  });

  it('does not offer a member a write the server would refuse, but lets them clear their own', async () => {
    expect(await saveNickname(place(false), 'me', 'bob', 'Capitaine')).toBe('not_allowed');
    setCommunityNickname.mockResolvedValue({ userId: 'me', nickname: null, setBy: 'me', at: 1 });
    expect(await saveNickname(place(false), 'me', 'me', '')).toBe('saved');
    expect(setCommunityNickname).toHaveBeenCalledTimes(1);
  });

  it('maps each typed refusal to its outcome', async () => {
    const cases: [string, string][] = [
      ['NICKNAME_REQUIRES_MODERATION', 'not_allowed'],
      ['USER_BLOCKED', 'blocked'],
      ['NICKNAME_ACTOR_MUTED', 'muted'],
      ['NICKNAME_TARGET_NOT_MEMBER', 'not_member'],
      ['nickname_too_long', 'too_long'],
      ['SOMETHING_ELSE', 'failed'],
    ];
    for (const [code, outcome] of cases) {
      setCommunityNickname.mockRejectedValueOnce(new ApiRefusalError(403, code, 'refused'));
      expect(await saveNickname(place(true), 'me', 'bob', 'X')).toBe(outcome);
    }
  });
});

describe('the community register is fed by the list and the event, merged by date', () => {
  it('a list read before a later live change cannot overrule it', async () => {
    applyCommunityNicknameEvent('w1', { userId: 'bob', nickname: 'New', setBy: 'mod', at: 20 });
    listCommunityNicknames.mockResolvedValue([
      { userId: 'bob', nickname: 'Old', setBy: 'mod', at: 10 },
    ]);
    expect(await loadCommunityNicknames('w1')).toBe(true);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('New');
  });

  it('a failed list keeps what the register held and says so', async () => {
    applyCommunityNicknameEvent('w1', { userId: 'bob', nickname: 'Kept', setBy: 'mod', at: 20 });
    listCommunityNicknames.mockRejectedValue(new Error('offline'));
    expect(await loadCommunityNicknames('w1')).toBe(false);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Kept');
  });

  it('drops a held entry the list no longer names - a member who left, a membership made afresh', async () => {
    applyCommunityNicknameEvent('w1', { userId: 'bob', nickname: 'Gone', setBy: 'mod', at: 5 });
    listCommunityNicknames.mockResolvedValue([]);
    expect(await loadCommunityNicknames('w1')).toBe(true);
    expect(nicknameEntry(scope, 'bob')).toBeNull();
  });

  it('keeps an entry an event brought while the list was in flight', async () => {
    let answer: (v: unknown[]) => void = () => {};
    listCommunityNicknames.mockReturnValue(new Promise((r) => (answer = r)));
    const loading = loadCommunityNicknames('w1');
    applyCommunityNicknameEvent('w1', { userId: 'bob', nickname: 'Fresh', setBy: 'mod', at: 30 });
    answer([]);
    expect(await loading).toBe(true);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Fresh');
  });

  it('an older read answering after a newer one never overwrites it', async () => {
    let first: (v: unknown[]) => void = () => {};
    listCommunityNicknames.mockReturnValueOnce(new Promise((r) => (first = r)));
    listCommunityNicknames.mockResolvedValueOnce([
      { userId: 'bob', nickname: 'Neuf', setBy: 'mod', at: 10 },
    ]);
    const older = loadCommunityNicknames('w1');
    expect(await loadCommunityNicknames('w1')).toBe(true);
    first([]);
    expect(await older).toBe(true);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Neuf');
  });

  it('an event naming nobody is accused, not applied', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    applyCommunityNicknameEvent('w1', { nickname: 'X' });
    expect(error).toHaveBeenCalled();
  });
});

const M1 = '11111111-1111-4111-8111-111111111111';
const listed = (over: Record<string, unknown> = {}) => ({
  userId: 'bob',
  nickname: 'Plain',
  setBy: 'mod',
  at: 10,
  rev: 3,
  memberId: M1,
  ...over,
});
/** The reader as wired: it answers what it opened (the action holds it). */
const readsAs = (map: OpenedNicknames) => readOpenedNicknames.mockResolvedValue(map);
const opened = (nickname: string | null, basedOnPlainRev: number): OpenedNicknames =>
  new Map([[M1, { nickname, basedOnPlainRev, minterUserId: 'mod', isReset: nickname === null }]]);

describe('the readers move to the device: an opened record names the member where it is not behind', () => {
  it('the list shows the opened record when its revision is at or above the plaintext revision', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(opened('Sealed', 3));
    expect(await loadCommunityNicknames('w1')).toBe(true);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('the plaintext stays where the record is behind the revision (a plaintext-only change passed it)', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(opened('Sealed', 2));
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });

  it('a sealed reset names the member as having no nickname', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(opened(null, 4));
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBeNull();
  });

  it('an entry of a server without revision or member id never lets a record speak (OLD SERVER)', async () => {
    listCommunityNicknames.mockResolvedValue([listed({ rev: undefined, memberId: undefined })]);
    readsAs(opened('Sealed', 99));
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });

  it('with no record read (writer off, no runtime, a failed read) the plaintext shows (MISSING RECORD)', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockResolvedValue(null);
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });

  it('a record that differs from a plaintext this device already held at the same date replaces it, whatever the order of letters', async () => {
    // "Zed" outranks "Sealed" in the register's tie rule: the held plaintext would win without the release.
    applyCommunityNicknameEvent('w1', listed({ nickname: 'Zed' }));
    listCommunityNicknames.mockResolvedValue([listed({ nickname: 'Zed' })]);
    readsAs(opened('Sealed', 3));
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('the event is resolved against the records the last read held: a record above wins, one behind does not (REVISION RACE)', () => {
    holdOpenedNicknames('w1', opened('Sealed', 5));
    applyCommunityNicknameEvent('w1', listed({ rev: 5, nickname: 'Plain' }));
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
    // A newer plaintext write (rev 6) is not yet sealed: its event must show the plaintext.
    applyCommunityNicknameEvent('w1', listed({ rev: 6, nickname: 'Newer', at: 20 }));
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Newer');
  });

  it('a stalled records read never delays the list: it is applied first, the records re-resolve it on completion', async () => {
    let answer: (v: OpenedNicknames) => void = () => {};
    readOpenedNicknames.mockReturnValue(new Promise((r) => (answer = r)));
    listCommunityNicknames.mockResolvedValue([listed()]);
    const loading = loadCommunityNicknames('w1');
    await vi.waitFor(() => expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain'));
    answer(opened('Sealed', 3));
    expect(await loading).toBe(true);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('an older overlapping read never overwrites the records a newer one holds (HOLD SEQUENCE)', async () => {
    let older: (v: OpenedNicknames) => void = () => {};
    readOpenedNicknames.mockReturnValueOnce(new Promise((r) => (older = r)));
    readOpenedNicknames.mockResolvedValueOnce(opened('Newer', 5));
    listCommunityNicknames.mockResolvedValue([listed({ rev: 5 })]);
    const first = loadCommunityNicknames('w1');
    // The older read's list is applied and it now waits on its records, when the newer one starts.
    await vi.waitFor(() => expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain'));
    expect(await loadCommunityNicknames('w1')).toBe(true);
    older(opened('Older', 5));
    await first;
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Newer');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Newer');
  });

  it('an event before any read shows the plaintext', () => {
    applyCommunityNicknameEvent('w1', listed());
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });
});

describe('the moderators compare a carried text with the opened record', () => {
  const item = (over: Record<string, unknown> = {}) => ({
    userId: 'bob',
    nickname: 'Carried',
    textSource: 'reporter' as const,
    ...over,
  });

  it('a text the server holds needs no comparison', () => {
    expect(checkReportedNickname('w1', item({ textSource: 'server' }))).toBeNull();
    expect(checkReportedNickname('w1', item({ nickname: null }))).toBeNull();
  });

  it('confirmed when the sealed text equals the carried one, differs when it does not, unchecked with no record or a record behind', async () => {
    listCommunityNicknames.mockResolvedValue([listed({ nickname: null })]);
    readsAs(opened('Carried', 3));
    await loadCommunityNicknames('w1');
    expect(checkReportedNickname('w1', item())).toEqual({ verdict: 'confirmed' });
    expect(checkReportedNickname('w1', item({ nickname: 'Invented' }))).toEqual({
      verdict: 'differs',
      recordNickname: 'Carried',
    });
    holdOpenedNicknames('w1', opened('Carried', 2));
    expect(checkReportedNickname('w1', item())).toEqual({
      verdict: 'unchecked',
      why: 'record-behind',
    });
    holdOpenedNicknames('w1', new Map());
    expect(checkReportedNickname('w1', item())).toEqual({
      verdict: 'unchecked',
      why: 'no-record',
    });
  });

  it('unchecked when this device never learned the member row (no list read yet)', () => {
    expect(checkReportedNickname('w1', item())).toEqual({
      verdict: 'unchecked',
      why: 'no-identity',
    });
  });
});

describe('N4 preparation: a record is applied only where its minter may have written it', () => {
  it('a record minted by someone who is no moderator leaves the plaintext (a demoted writer)', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    // MUTATION: removing authorizeOpenedNicknames from loadCommunityNicknames shows "Sealed" here.
    readsAs(
      new Map([
        [M1, { nickname: 'Sealed', basedOnPlainRev: 3, minterUserId: 'demoted', isReset: false }],
      ])
    );
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });

  it('a held snapshot never carries a refused record to the event path', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(
      new Map([
        [M1, { nickname: 'Sealed', basedOnPlainRev: 3, minterUserId: 'demoted', isReset: false }],
      ])
    );
    await loadCommunityNicknames('w1');
    expect(heldOpenedNicknames('w1')?.size).toBe(0);
  });
});

describe('refreshCommunityNicknames - the coalesced re-read on a nickname record signal', () => {
  it('costs two list reads for a burst, never one each', async () => {
    let release: (v: unknown[]) => void = () => {};
    listCommunityNicknames.mockReturnValueOnce(new Promise((r) => (release = r)));
    listCommunityNicknames.mockResolvedValue([]);
    const first = refreshCommunityNicknames('w9', 'test');
    for (let i = 0; i < 5; i++) void refreshCommunityNicknames('w9', 'test');
    release([]);
    await first;
    // MUTATION: calling loadCommunityNicknames per event makes this 6.
    expect(listCommunityNicknames).toHaveBeenCalledTimes(2);
  });
});

describe('refreshMemberNickname - the targeted re-read on the record-written signal', () => {
  const rec = (nickname: string | null, minterUserId = 'mod') => ({
    nickname,
    basedOnPlainRev: 3,
    minterUserId,
    isReset: nickname === null,
  });
  beforeEach(() => resetCommunityRoster());

  /** Learns member M1 the way a list does, so the signal has an identity and a statement to use. */
  async function learnBob() {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockResolvedValue(new Map());
    await loadCommunityNicknames('w1');
    listCommunityNicknames.mockClear();
    readOpenedNicknames.mockClear();
    getWorkspaceDetailById.mockClear();
  }

  it('reads ONE member record, no list and no roster fetch, and shows it', async () => {
    await learnBob();
    holdCommunityRoster('w1', { moderators: new Set(['mod']), members: new Set(['mod', 'bob']) });
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed')]]));
    await refreshMemberNickname('w1', M1, 'test');
    // MUTATION: a list-level read (or a roster fetch) per signal makes these fail - the O(N^2) cost.
    expect(readOpenedNicknames).toHaveBeenCalledTimes(1);
    expect(readOpenedNicknames).toHaveBeenCalledWith('w1', undefined, M1);
    expect(listCommunityNicknames).not.toHaveBeenCalled();
    expect(getWorkspaceDetailById).not.toHaveBeenCalled();
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Sealed');
  });

  it('a roster NEVER fetched is not judged on the signal path: one list read fetches it, and nothing is erased meanwhile', async () => {
    await learnBob(); // every earlier record was none: the roster was never fetched
    // An older record of the member is held; the signal path must not merge "absent" over it.
    mergeOpenedNickname('w1', M1, {
      nickname: 'Old',
      basedOnPlainRev: 3,
      minterUserId: 'bob',
      isReset: false,
    });
    let release: (v: unknown[]) => void = () => {};
    listCommunityNicknames.mockReturnValue(new Promise((r) => (release = r)));
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed')]]));
    const signal = refreshMemberNickname('w1', M1, 'test');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // MUTATION: merging the dropped record as null erases 'Old' here.
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Old');
    release([listed()]);
    await signal;
    expect(getWorkspaceDetailById).toHaveBeenCalledTimes(1);
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Sealed');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('an unknown roster on the signal path does not erase a record a CONCURRENT first list read approves', async () => {
    await learnBob();
    let releaseRecords: (v: unknown) => void = () => {};
    readOpenedNicknames.mockReturnValueOnce(new Promise((r) => (releaseRecords = r)));
    listCommunityNicknames.mockResolvedValue([listed()]);
    const listRead = loadCommunityNicknames('w1');
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed')]]));
    await refreshMemberNickname('w1', M1, 'test');
    releaseRecords(new Map([[M1, rec('Sealed')]]));
    await listRead;
    // MUTATION: the null merge of the unknown-roster drop bumps the mark and the hold deletes M1.
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Sealed');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('a community that leaves while a list read is in flight gets nothing held back (records, roster)', async () => {
    let release: (v: unknown) => void = () => {};
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockReturnValueOnce(new Promise((r) => (release = r)));
    const listRead = loadCommunityNicknames('w1');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    // What forgetWorkspaceRepairState does for the nicknames when the community leaves.
    forgetOpenedNicknames('w1');
    forgetCommunityRoster('w1');
    forgetNicknameListState('w1');
    release(new Map([[M1, rec('Sealed')]]));
    await listRead;
    // MUTATION: without the sequence bump the read holds its roster and records again.
    expect(heldOpenedNicknames('w1')).toBeUndefined();
    expect(heldCommunityRoster('w1')).toBeUndefined();
  });

  it('a record whose writer is a member with no grant is refused on this path too', async () => {
    await learnBob();
    holdCommunityRoster('w1', {
      moderators: new Set(['mod']),
      members: new Set(['mod', 'bob', 'demoted']),
    });
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed', 'demoted')]]));
    await refreshMemberNickname('w1', M1, 'test');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
  });

  it('a writer promoted after the held roster was read is NOT accused: one list read picks the promotion up', async () => {
    await learnBob();
    // The held roster does not know that 'late' was promoted; the fresh detail answer does.
    holdCommunityRoster('w1', {
      moderators: new Set(['mod']),
      members: new Set(['mod', 'bob', 'late']),
    });
    getWorkspaceDetailById.mockResolvedValue({
      members: [
        { userId: 'mod', roleIds: ['r1'] },
        { userId: 'bob', roleIds: [] },
        { userId: 'late', roleIds: ['r1'] },
      ],
      roles: [{ id: 'r1', name: 'Moderateur', permissions: ['channel.moderate'] }],
    });
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed', 'late')]]));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await refreshMemberNickname('w1', M1, 'test');
    // MUTATION: accusing against the held roster logs an error and leaves the plaintext.
    expect(error).not.toHaveBeenCalled();
    expect(listCommunityNicknames).toHaveBeenCalledTimes(1);
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('a one-member merge made while a list read was in flight survives that list read (N2)', async () => {
    await learnBob();
    holdCommunityRoster('w1', { moderators: new Set(['mod']), members: new Set(['mod', 'bob']) });
    // The list read's records request is parked: it asked BEFORE the merge below.
    let release: (v: unknown) => void = () => {};
    readOpenedNicknames.mockReturnValueOnce(new Promise((r) => (release = r)));
    listCommunityNicknames.mockResolvedValue([listed()]);
    const listRead = loadCommunityNicknames('w1');
    // The signal path completes meanwhile with the member's NEW record.
    readOpenedNicknames.mockResolvedValueOnce(new Map([[M1, rec('Newer')]]));
    await refreshMemberNickname('w1', M1, 'test');
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Newer');
    // The parked answer is OLDER (no record for the member at all): it must not erase the merge.
    release(new Map());
    await listRead;
    // MUTATION: holding without the merge mark drops 'Newer' and shows the plaintext.
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Newer');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Newer');
  });

  it('a member this device does not know yet takes ONE list-level read instead', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockResolvedValue(new Map());
    await refreshMemberNickname('w1', M1, 'test');
    expect(listCommunityNicknames).toHaveBeenCalledTimes(1);
  });

  it('an unreadable answer keeps what is held', async () => {
    await learnBob();
    holdCommunityRoster('w1', { moderators: new Set(['mod']), members: new Set(['mod', 'bob']) });
    readOpenedNicknames.mockResolvedValue(new Map([[M1, rec('Sealed')]]));
    await refreshMemberNickname('w1', M1, 'test');
    readOpenedNicknames.mockResolvedValue(null);
    await refreshMemberNickname('w1', M1, 'test');
    expect(heldOpenedNicknames('w1')?.get(M1)?.nickname).toBe('Sealed');
  });
});

describe('sign-out ends the list reads of the account that left (N4 preparation)', () => {
  it("A's list read in flight at sign-out, B's read started: nothing of A is held when A's answers", async () => {
    let releaseA: (v: unknown) => void = () => {};
    listCommunityNicknames.mockResolvedValue([listed()]);
    readOpenedNicknames.mockReturnValueOnce(new Promise((r) => (releaseA = r)));
    const readA = loadCommunityNicknames('w1');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    // Sign-out of A (clearUserLocally), then B signs in and starts its own read of the same community.
    resetOpenedNicknames();
    resetCommunityRoster();
    resetNicknameListState();
    readOpenedNicknames.mockReturnValueOnce(new Promise(() => {}));
    void loadCommunityNicknames('w1');
    releaseA(
      new Map([
        [M1, { nickname: 'FromA', basedOnPlainRev: 3, minterUserId: 'mod', isReset: false }],
      ])
    );
    await readA;
    // MUTATION: clearing the sequences instead of bumping them makes A's read current again.
    expect(heldOpenedNicknames('w1')).toBeUndefined();
    expect(heldCommunityRoster('w1')).toBeUndefined();
  });
});

describe('list-level reads apply the authority check with a fresh roster', () => {
  it('a record of a writer who left the community stands', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(
      new Map([
        [M1, { nickname: 'Sealed', basedOnPlainRev: 3, minterUserId: 'gone', isReset: false }],
      ])
    );
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });

  it('an unreadable roster leaves the plaintext, and the next read retries', async () => {
    listCommunityNicknames.mockResolvedValue([listed()]);
    readsAs(opened('Sealed', 3));
    getWorkspaceDetailById.mockRejectedValueOnce(new Error('down'));
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Plain');
    await loadCommunityNicknames('w1');
    expect(nicknameEntry(scope, 'bob')?.nickname).toBe('Sealed');
  });
});
