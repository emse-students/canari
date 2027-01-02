import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Whether this tab leads, as the send path reads it. */
const tab = vi.hoisted(() => ({ leads: true }));
vi.mock('$lib/mls-client/stateAuthority', () => ({
  refusesCommitsHere: () => !tab.leads,
  promotedSinceLoad: () => false,
}));
const delegateCommitToLeader = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/chat/tabCommitDelegation', () => ({ delegateCommitToLeader }));
vi.mock('$lib/utils/graine/runtime', () => ({
  requireGraineRuntime: () => ({ deviceKey: () => new Uint8Array(32) }),
}));
/** What the leader's open of a handed frame returns (`null`: the device key changed). */
const opened = vi.hoisted(() => ({ bytes: null as Uint8Array | null, lose: false }));
vi.mock('$lib/encryption', () => ({
  sealBytes: async () => ({ iv: new Uint8Array([1]), cipherText: new Uint8Array([2]) }),
  openSealedBytes: async () => {
    // The lead leaving during the leader's open of a handed frame.
    if (opened.lose) tab.leads = false;
    return opened.bytes;
  },
}));

import {
  FrameNotHandedError,
  frameHandoverExecutors,
  sendFrameFromThisTab,
} from './frameFromAnyTab';
import { FollowerTabSendError } from './commitSubmission';
import { authorDescriptor } from '$lib/crypto/messageAuthorship';
import { keySource, newTestAuthor } from '$lib/crypto/messageAuthorship.testKit';
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import { canari } from '$lib/proto/canari.js';
import { encodeAppMessage, mkVisibleSystem } from '$lib/proto/codec';

const GROUP = 'group-0123456789';
const BYTES = new Uint8Array([7, 7, 7]);
const AUTHOR = 'alice:dev-a';
/** A service that reads no signing key: these cases send without asking for a proof. */
const NO_KEYS = {
  ...keySource({}),
  getUserId: () => 'alice',
  getDeviceId: () => 'dev-a',
  getGroupMemberIdentities: async (): Promise<string[]> => [],
};

/** A leader's service: it sends `bytes` with a real proof, and holds `tree` as its live state. */
async function signingService(tree: 'signer' | 'another-key' = 'signer') {
  const alice = await newTestAuthor(AUTHOR);
  const body = encodeAppMessage(mkVisibleSystem('groupRenamed', '{"newName":"x"}'));
  const signature = await webCryptoEngine.signWithSessionKey(
    alice.secret,
    await authorDescriptor(GROUP, AUTHOR, body)
  );
  const authorProof = canari.AuthorProof.encode(
    canari.AuthorProof.create({ version: 1, author: AUTHOR, signature })
  ).finish();
  const held = tree === 'signer' ? alice : await newTestAuthor(AUTHOR);
  return {
    body,
    authorProof,
    svc: {
      ...keySource({ tree: [held] }),
      getUserId: () => 'alice',
      getDeviceId: () => 'dev-a',
      getGroupMemberIdentities: vi.fn(async (): Promise<string[]> => [AUTHOR]),
      sendMessage: vi.fn(async () => ({ sealed: new Uint8Array([1]), authorProof, receivedAt: 5 })),
    },
  };
}
/** The sealed half of a `SentFrame`, which these cases do not read. */
const FRAME_BYTES = { sealed: new Uint8Array([1]), authorProof: new Uint8Array([2]) };

describe('sendFrameFromThisTab when the lead leaves during the send (review of #2515)', () => {
  beforeEach(() => {
    tab.leads = true;
    delegateCommitToLeader.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  /** A send that the service refuses after its count because the lead left inside it. */
  const leadLostService = () => ({
    ...NO_KEYS,
    sendMessage: vi.fn(async () => {
      tab.leads = false;
      throw new FollowerTabSendError(GROUP, 'lead-lost');
    }),
  });

  const SEALED = { iv: 'AQ==', cipherText: 'Ag==' };
  const answered = (authorProof: { iv: string; cipherText: string }) =>
    delegateCommitToLeader.mockResolvedValue({
      status: 'done',
      value: { receivedAt: 42, authorProof },
    });

  it("asks for the leader's author proof only when the caller wants it, and opens it", async () => {
    opened.bytes = new Uint8Array([9]);
    answered(SEALED);
    await expect(
      sendFrameFromThisTab(leadLostService(), GROUP, BYTES, { wantsAuthorProof: true })
    ).resolves.toEqual({ receivedAt: 42, authorProof: new Uint8Array([9]) });
    expect(delegateCommitToLeader.mock.calls[0][0]).toMatchObject({ wantsAuthorProof: true });
    delegateCommitToLeader.mockClear();
    await sendFrameFromThisTab(leadLostService(), GROUP, BYTES);
    expect(delegateCommitToLeader.mock.calls[0][0]).not.toHaveProperty('wantsAuthorProof');
  });

  it("takes a previous-build leader's bare string as no proof, said once at debug", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    delegateCommitToLeader.mockResolvedValue({
      status: 'done',
      value: { receivedAt: 42, authorProof: 'Ag==' },
    });
    for (let i = 0; i < 2; i++) {
      await expect(
        sendFrameFromThisTab(leadLostService(), GROUP, BYTES, { wantsAuthorProof: true })
      ).resolves.toEqual({ receivedAt: 42 });
    }
    expect(error).not.toHaveBeenCalled();
    expect(debug.mock.calls.filter((c) => String(c[0]).includes('previous build'))).toHaveLength(1);
    error.mockRestore();
  });

  it.each([
    ['is not base64', { iv: '%%%', cipherText: '%%%' }, new Uint8Array([9])],
    ['does not open', SEALED, null],
  ] as const)(
    'drops, at error, a proof that %s - the frame is still sent',
    async (_, sealed, bytes) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      opened.bytes = bytes;
      answered(sealed);
      await expect(
        sendFrameFromThisTab(leadLostService(), GROUP, BYTES, { wantsAuthorProof: true })
      ).resolves.toEqual({ receivedAt: 42 });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('author proof'));
      error.mockRestore();
    }
  );

  it('hands the gesture to the leader tab, which sends it and answers its time', async () => {
    delegateCommitToLeader.mockResolvedValue({ status: 'done', value: { receivedAt: 42 } });
    const svc = leadLostService();
    await expect(sendFrameFromThisTab(svc, GROUP, BYTES)).resolves.toEqual({ receivedAt: 42 });
    expect(svc.sendMessage).toHaveBeenCalledTimes(1);
    expect(delegateCommitToLeader).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'emit-frame', groupId: GROUP, delivery: 'visible' })
    );
  });

  it("fails as the caller's typed failure when the leader does not send it - never lost", async () => {
    delegateCommitToLeader.mockResolvedValue({ status: 'refused', reason: 'leader-gone' });
    const refused = await sendFrameFromThisTab(leadLostService(), GROUP, BYTES).catch(
      (e: unknown) => e
    );
    expect(refused).toBeInstanceOf(FrameNotHandedError);
  });

  it('rethrows every other failure of the send unchanged, and hands nothing over', async () => {
    const boom = new Error('network');
    const svc = { ...NO_KEYS, sendMessage: vi.fn(async () => Promise.reject(boom)) };
    await expect(sendFrameFromThisTab(svc, GROUP, BYTES)).rejects.toBe(boom);
    expect(delegateCommitToLeader).not.toHaveBeenCalled();
  });
});

describe("the leader half when the lead leaves it while it runs a follower's frame", () => {
  const OP = {
    kind: 'emit-frame' as const,
    groupId: GROUP,
    frame: { iv: 'AQ==', cipherText: 'Ag==' },
    delivery: 'visible' as const,
  };
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    tab.leads = true;
    opened.bytes = BYTES;
    opened.lose = false;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('answers unsent by value when the send refuses with lead-lost - nothing at error', async () => {
    const svc = {
      ...NO_KEYS,
      sendMessage: vi.fn(async () => {
        tab.leads = false;
        throw new FollowerTabSendError(GROUP, 'lead-lost');
      }),
    };
    await expect(frameHandoverExecutors(() => svc)['emit-frame'](OP)).resolves.toEqual({
      unsent: 'lead-lost',
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('never delegates: a lead lost during the open reaches the send, which refuses it by type', async () => {
    delegateCommitToLeader.mockReset();
    opened.lose = true;
    // As `BaseMlsService.sendMessage` does at its entry for a document that led and lost the lead.
    const svc = {
      ...NO_KEYS,
      sendMessage: vi.fn(async () => {
        if (!tab.leads) throw new FollowerTabSendError(GROUP, 'lead-lost');
        return { receivedAt: 1, ...FRAME_BYTES };
      }),
    };
    await expect(frameHandoverExecutors(() => svc)['emit-frame'](OP)).resolves.toEqual({
      unsent: 'lead-lost',
    });
    expect(delegateCommitToLeader).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('a lead lost during the post is a frame on the wire: answered sent', async () => {
    const svc = {
      ...NO_KEYS,
      sendMessage: vi.fn(async () => {
        tab.leads = false;
        return { receivedAt: 77, ...FRAME_BYTES };
      }),
    };
    await expect(frameHandoverExecutors(() => svc)['emit-frame'](OP)).resolves.toEqual({
      receivedAt: 77,
    });
  });

  it('answers the proof sealed, and only to a request that asks for it', async () => {
    const { svc, body } = await signingService();
    opened.bytes = body;
    const run = frameHandoverExecutors(() => svc)['emit-frame'];
    await expect(run({ ...OP, wantsAuthorProof: true })).resolves.toEqual({
      receivedAt: 5,
      authorProof: { iv: 'AQ==', cipherText: 'Ag==' },
    });
    expect(await run(OP)).not.toHaveProperty('authorProof');
  });

  it('answers no proof that fails against the key it was signed with, and says so at error', async () => {
    const { svc, body } = await signingService('another-key');
    opened.bytes = body;
    const run = frameHandoverExecutors(() => svc)['emit-frame'];
    await expect(run({ ...OP, wantsAuthorProof: true })).resolves.toEqual({ receivedAt: 5 });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('is not kept'));
  });

  it("reads its own leaf, not another user's leaf of the same device id", async () => {
    const { svc, body } = await signingService();
    opened.bytes = body;
    const [alice, bob] = [
      await svc.memberSignatureKey(GROUP, AUTHOR),
      await newTestAuthor('bob:dev-a'),
    ];
    svc.getGroupMemberIdentities.mockResolvedValue([bob.identity, AUTHOR]);
    svc.memberSignatureKey = async (_group, identity) =>
      identity === bob.identity ? bob.publicKey : alice;
    const run = frameHandoverExecutors(() => svc)['emit-frame'];
    await expect(run({ ...OP, wantsAuthorProof: true })).resolves.toHaveProperty('authorProof');
    expect(error).not.toHaveBeenCalled();
  });

  it('keeps the proof of a frame whose group moved after the post, and says nothing', async () => {
    const { svc, body, authorProof } = await signingService();
    opened.bytes = body;
    // A kick or a re-Welcome lands between the post and the check: the tree no longer answers.
    const send = svc.sendMessage.getMockImplementation()!;
    svc.sendMessage.mockImplementation(async () => {
      const sent = await send();
      svc.memberSignatureKey = async () => {
        throw new Error('GroupNotFound');
      };
      svc.getGroupMemberIdentities.mockRejectedValue(new Error('GroupNotFound'));
      return sent;
    });
    const run = frameHandoverExecutors(() => svc)['emit-frame'];
    const answer = await run({ ...OP, wantsAuthorProof: true });
    expect(answer).toHaveProperty('authorProof');
    expect(authorProof.length).toBeGreaterThan(0);
    expect(error).not.toHaveBeenCalled();
  });

  it('answers no proof when no leaf was readable before the send, at debug and no higher', async () => {
    const { svc, body } = await signingService();
    opened.bytes = body;
    svc.getGroupMemberIdentities.mockResolvedValue([]);
    const run = frameHandoverExecutors(() => svc)['emit-frame'];
    await expect(run({ ...OP, wantsAuthorProof: true })).resolves.toEqual({ receivedAt: 5 });
    expect(console.debug).toHaveBeenCalledWith(expect.stringContaining('will not be kept'));
    expect(error).not.toHaveBeenCalled();
  });

  it('still throws every other failure - a defect stays one', async () => {
    const boom = new Error('network');
    const svc = { ...NO_KEYS, sendMessage: vi.fn(async () => Promise.reject(boom)) };
    await expect(frameHandoverExecutors(() => svc)['emit-frame'](OP)).rejects.toBe(boom);
  });

  it('the follower that asked gets FrameNotHandedError(lead-lost), and hands it on no further', async () => {
    tab.leads = false;
    delegateCommitToLeader.mockReset();
    delegateCommitToLeader.mockResolvedValue({ status: 'done', value: { unsent: 'lead-lost' } });
    const refused = await sendFrameFromThisTab(
      { ...NO_KEYS, sendMessage: vi.fn() },
      GROUP,
      BYTES
    ).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(FrameNotHandedError);
    expect((refused as FrameNotHandedError).reason).toBe('lead-lost');
    expect(delegateCommitToLeader).toHaveBeenCalledTimes(1);
  });
});
