// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const DEVICE_KEY = vi.hoisted(() => btoa('k'.repeat(32)));
vi.mock('$lib/utils/graine/runtime', () => ({
  requireGraineRuntime: () => ({ deviceKey: () => DEVICE_KEY }),
}));
// Names are a profile read nothing here is about: every id draws as itself.
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveDisplayNames: async () => (id: string) => id,
}));

import { canari } from '$lib/proto/canari.js';
import { authorDescriptor } from '$lib/crypto/messageAuthorship';
import { keySource, newTestAuthor } from '$lib/crypto/messageAuthorship.testKit';
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import { frameHandoverExecutors } from '$lib/mls-client/frameFromAnyTab';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { sendVisibleNotice, type NoticeWriter } from './visibleNotices';

const GROUP = 'group-joined-later';

/** The leader tab: it holds the group, signs what it sends, and answers as its executor does. */
async function leader(device: string) {
  const alice = await newTestAuthor(`alice:${device}`);
  const mlsService = createMlsServiceStub();
  Object.assign(mlsService, keySource({ tree: [alice] }));
  vi.mocked(mlsService.getUserId).mockReturnValue('alice');
  vi.mocked(mlsService.getDeviceId).mockReturnValue(device);
  vi.mocked(mlsService.getGroupMemberIdentities).mockResolvedValue([alice.identity]);
  vi.mocked(mlsService.sendMessage).mockImplementation(async (groupId, bytes) => {
    const signature = await webCryptoEngine.signWithSessionKey(
      alice.secret,
      await authorDescriptor(groupId, alice.identity, bytes as Uint8Array)
    );
    const authorProof = canari.AuthorProof.encode(
      canari.AuthorProof.create({ version: 1, author: alice.identity, signature })
    ).finish();
    return { sealed: new Uint8Array(), authorProof, receivedAt: 5 };
  });
  return frameHandoverExecutors(() => mlsService)['emit-frame'];
}

/** A follower whose own copy of the state does not hold the group. */
function follower() {
  const mlsService = createMlsServiceStub();
  vi.mocked(mlsService.getDeviceId).mockReturnValue('dev-a');
  const memberSignatureKey = vi.fn().mockRejectedValue(new Error('GroupNotFound'));
  Object.assign(mlsService, { memberSignatureKey });
  return { mlsService, memberSignatureKey };
}

interface RenameCase {
  answerFor?: string;
  signedBy?: string;
}

/**
 * Renames from the follower tab, device `dev-a`; `answerFor` is the message id the leader seals its
 * answer for, `signedBy` the device whose proof it answers.
 */
async function rename({ answerFor, signedBy = 'dev-a' }: RenameCase = {}) {
  const run = await leader(signedBy);
  const { mlsService, memberSignatureKey } = follower();
  vi.spyOn(mlsGestureHost(), 'runsHere').mockReturnValue(false);
  vi.spyOn(mlsGestureHost(), 'handOver').mockImplementation(async (op) => {
    const emit = op as Parameters<typeof run>[0];
    const value = await run(answerFor ? { ...emit, messageId: answerFor } : emit);
    return { status: 'done', value } as never;
  });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const addMessageToChat = vi.fn<NoticeWriter>(async () => {});

  await sendVisibleNotice(
    mlsService,
    GROUP,
    'groupRenamed',
    { newName: 'x' },
    { contactName: 'c', actor: 'alice', addMessageToChat }
  );
  return { authorship: addMessageToChat.mock.calls[0][3]?.authorship, error, memberSignatureKey };
}

/**
 * A FOLLOWER TAB RECORDS THE PROOF THE LEADER VERIFIED, and never re-verifies it: its copy of the MLS
 * state misses a group the leader joined since, so a check against it drops a good proof on the
 * ordinary multi-tab path (create a group from a follower, then rename it).
 */
describe('the own notice of a follower tab', () => {
  it('keeps the proof though its own tree does not hold the group', async () => {
    const { authorship, error, memberSignatureKey } = await rename();
    expect(authorship).toBeDefined();
    expect(memberSignatureKey).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('records no proof that names another device than this one, and says so at error', async () => {
    const { authorship, error } = await rename({ signedBy: 'dev-b' });
    expect(authorship).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('names another device'));
    vi.restoreAllMocks();
  });

  it('records no proof sealed for another message id', async () => {
    const { authorship, error } = await rename({ answerFor: 'another-message' });
    expect(authorship).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('does not open for this frame'));
    vi.restoreAllMocks();
  });
});
