// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveDisplayNames: async () => (id: string) => id,
}));

import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { decodeAppMessage } from '$lib/proto/codec';
import { setGroupImageAndBroadcast } from './groupActions';
import { ApiRefusalError } from '$lib/utils/apiRefusal';
import { readGroupImageFrame } from './groupImage';

/**
 * SETTING A GROUP PICTURE (owner, 2026-12-30): an ENCRYPTED attachment. The server learns the id and
 * that it is sealed; the members learn the id AND the key from one MLS frame, the only carrier of the
 * key - so a frame that is not delivered is thrown, never swallowed.
 */
const GROUP = 'g-pic';
const PICTURE = {
  mediaId: 'media-1',
  ref: { key: '1'.repeat(64), iv: '2'.repeat(24), mimeType: 'image/jpeg', size: 900 },
};
const ownNotice = () => ({ contactName: GROUP, addMessageToChat: vi.fn(async () => {}) });

function answering(mls: ReturnType<typeof createMlsServiceStub>, receivedAt: number | null) {
  vi.mocked(mls.sendMessage).mockImplementation(
    async () => ({ sealed: new Uint8Array(), receivedAt }) as never
  );
  return mls;
}

/** The id the first frame was sent under: what the PATCH names, and the server's receipt is keyed by. */
function sentMessageId(mls: ReturnType<typeof createMlsServiceStub>): string {
  return decodeAppMessage(vi.mocked(mls.sendMessage).mock.calls[0][1] as Uint8Array)!.messageId;
}

function sentPayload(mls: ReturnType<typeof createMlsServiceStub>) {
  const frame = decodeAppMessage(vi.mocked(mls.sendMessage).mock.calls[0][1] as Uint8Array);
  return JSON.parse(frame!.system!.data || '{}');
}

describe('setGroupImageAndBroadcast', () => {
  it('tells the server the picture is sealed, then sends id AND key inside the frame', async () => {
    const receivedAt = Date.now() + 10;
    const mls = answering(createMlsServiceStub(), receivedAt);
    const dated = await setGroupImageAndBroadcast({
      mlsService: mls,
      groupId: GROUP,
      picture: PICTURE,
      userId: 'alice',
      deviceKeyB64: 'k',
      ownNotice: ownNotice(),
    });
    // The row follows the frame: the PATCH NAMES the frame (never a time of its own), and the
    // server dates the row by its receipt of it.
    expect(mls.setGroupImage).toHaveBeenCalledWith(GROUP, 'media-1', {
      sealed: true,
      frame: sentMessageId(mls),
    });
    expect(vi.mocked(mls.setGroupImage).mock.calls[0][2]).not.toHaveProperty('at');
    // THE ID THE PATCH NAMES IS THE ID THE SEND CARRIED (the receipt the server dates the row by is
    // keyed by the send's id): the send is handed the frame's own id as its third argument.
    expect(vi.mocked(mls.sendMessage).mock.calls[0][2]).toBe(sentMessageId(mls));
    expect(vi.mocked(mls.sendMessage).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(mls.setGroupImage).mock.invocationCallOrder[0]
    );
    expect(sentPayload(mls)).toEqual({ imageMediaId: 'media-1', image: PICTURE.ref });
    // The acting device dates its own row by the bound every receiver applies.
    expect(dated).toMatchObject({ mediaId: 'media-1', ref: PICTURE.ref });
    const frame = decodeAppMessage(vi.mocked(mls.sendMessage).mock.calls[0][1] as Uint8Array);
    const again = readGroupImageFrame(sentPayload(mls), dated!.at, Number(frame!.sentAt));
    expect('kept' in again).toBe(true);
  });

  it('a removal tells the server no picture and sends a null id with no key', async () => {
    const receivedAt = Date.now() + 10;
    const mls = answering(createMlsServiceStub(), receivedAt);
    const dated = await setGroupImageAndBroadcast({
      mlsService: mls,
      groupId: GROUP,
      picture: null,
      userId: 'alice',
      deviceKeyB64: 'k',
      ownNotice: ownNotice(),
    });
    expect(mls.setGroupImage).toHaveBeenCalledWith(GROUP, null, {
      sealed: false,
      frame: sentMessageId(mls),
    });
    expect(sentPayload(mls)).toEqual({ imageMediaId: null });
    expect(dated?.mediaId).toBeNull();
  });

  it('THROWS when the frame is not delivered: the key has no other route to the members', async () => {
    const mls = createMlsServiceStub();
    vi.mocked(mls.sendMessage).mockRejectedValue(new Error('offline'));
    await expect(
      setGroupImageAndBroadcast({
        mlsService: mls,
        groupId: GROUP,
        picture: PICTURE,
        userId: 'alice',
        deviceKeyB64: 'k',
        ownNotice: ownNotice(),
      })
    ).rejects.toThrow('offline');
    // The ratchet the failed send touched is checkpointed all the same.
    expect(mls.persistCheckpoint).toHaveBeenCalled();
    // THE ROW FOLLOWS THE FRAME: a frame that failed leaves the server row (and the picture the
    // members still show) untouched, the divergence the review named.
    expect(mls.setGroupImage).not.toHaveBeenCalled();
  });

  it('a row write that fails after the delivered frame is retried once, logged at ERROR, never thrown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mls = answering(createMlsServiceStub(), Date.now() + 10);
    vi.mocked(mls.setGroupImage).mockRejectedValue(new Error('503'));
    const dated = await setGroupImageAndBroadcast({
      mlsService: mls,
      groupId: GROUP,
      picture: PICTURE,
      userId: 'alice',
      deviceKeyB64: 'k',
      ownNotice: ownNotice(),
    });
    expect(mls.setGroupImage).toHaveBeenCalledTimes(2);
    expect(dated).toMatchObject({ mediaId: 'media-1' });
    expect(error.mock.calls.filter((c) => String(c[0]).includes('was not stated')).length).toBe(2);
    error.mockRestore();
  });

  it('a refusal of the row (no receipt, not ours) is an answer: logged at ERROR, NOT retried', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mls = answering(createMlsServiceStub(), Date.now() + 10);
    vi.mocked(mls.setGroupImage).mockRejectedValue(new ApiRefusalError(403, null, 'refused'));
    await setGroupImageAndBroadcast({
      mlsService: mls,
      groupId: GROUP,
      picture: PICTURE,
      userId: 'alice',
      deviceKeyB64: 'k',
      ownNotice: ownNotice(),
    });
    expect(mls.setGroupImage).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('not retried');
    error.mockRestore();
  });

  it('leaves the local row undated, and says so at ERROR, when the answer names no server time', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mls = answering(createMlsServiceStub(), null);
    const dated = await setGroupImageAndBroadcast({
      mlsService: mls,
      groupId: GROUP,
      picture: PICTURE,
      userId: 'alice',
      deviceKeyB64: 'k',
      ownNotice: ownNotice(),
    });
    expect(dated).toBeNull();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('no receive time');
    error.mockRestore();
  });
});
