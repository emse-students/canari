import { describe, expect, it, vi } from 'vitest';

import type { IStorage } from '$lib/db/types';

import { drawDepartureNotices, type DepartureNoticeDeps } from './departureNotices';

// The names are resolved over the network; the sentence itself is `visibleNotices`' own test.
vi.mock('./visibleNotices', () => ({
  memberLeftContent: vi.fn(async (leaver: string) => `left:${leaver}`),
}));

const GROUP = '11111111-2222-4333-8444-555555555555';
const BOB = { userId: 'bob', noticeId: 'n-bob', leftAt: 1_000 };

function deps(held: readonly string[] = []) {
  const getMessage = vi.fn(async (_c: string, id: string) => (held.includes(id) ? {} : null));
  const addMessageToChat = vi.fn<DepartureNoticeDeps['addMessageToChat']>(async () => {});
  const lines: string[] = [];
  return {
    addMessageToChat,
    lines,
    value: {
      storage: { getMessage } as unknown as IStorage,
      userId: 'alice',
      deviceKeyB64: 'k',
      addMessageToChat,
      log: (m: string) => lines.push(m),
    } satisfies DepartureNoticeDeps,
  };
}

describe('drawDepartureNotices - the "X left" line from the server record (RM-8)', () => {
  it('writes it under the notice id, dated when the server recorded it', async () => {
    const d = deps();

    await drawDepartureNotices(d.value, GROUP, [BOB]);

    expect(d.addMessageToChat).toHaveBeenCalledTimes(1);
    const [sender, content, conversation, options] = d.addMessageToChat.mock.calls[0];
    expect(sender).toBe('system');
    expect(content).toContain('bob');
    expect(conversation).toBe(GROUP);
    expect(options).toMatchObject({
      messageId: 'n-bob',
      isSystem: true,
      serverTimestamp: 1_000,
      soleWriter: true,
    });
  });

  it('writes nothing when the row is held - the signed notice arrived, or it was drawn before', async () => {
    const d = deps(['n-bob']);
    await drawDepartureNotices(d.value, GROUP, [BOB]);
    expect(d.addMessageToChat).not.toHaveBeenCalled();
  });

  it('draws no line for our own departure', async () => {
    const d = deps();
    await drawDepartureNotices(d.value, GROUP, [{ ...BOB, userId: 'ALICE' }]);
    expect(d.addMessageToChat).not.toHaveBeenCalled();
  });

  it('logs one that cannot be written and still draws the others', async () => {
    const d = deps();
    d.addMessageToChat.mockRejectedValueOnce(new Error('disk'));

    await drawDepartureNotices(d.value, GROUP, [BOB, { ...BOB, userId: 'carol', noticeId: 'n-c' }]);

    expect(d.addMessageToChat).toHaveBeenCalledTimes(2);
    expect(d.lines).toContainEqual(expect.stringContaining('not drawn: Error: disk'));
  });
});
