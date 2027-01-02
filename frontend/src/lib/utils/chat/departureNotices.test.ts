import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IStorage } from '$lib/db/types';

import { drawDepartureNotices, type DepartureNoticeDeps } from './departureNotices';

// The names are resolved over the network; the sentence itself is `visibleNotices`' own test.
vi.mock('./visibleNotices', () => ({
  memberLeftContent: vi.fn(async (leaver: string) => `left:${leaver}`),
}));

const GROUP = '11111111-2222-4333-8444-555555555555';
const BOB = { userId: 'bob', noticeId: 'n-bob', leftAt: 1_000 };

function deps(held: readonly string[] = []) {
  const rows = new Set(held);
  const getMessage = vi.fn(async (_c: string, id: string) => (rows.has(id) ? {} : null));
  const addMessageToChat = vi.fn<DepartureNoticeDeps['addMessageToChat']>(
    async (_s, _c, _n, options) => {
      if (options?.messageId) rows.add(options.messageId);
    }
  );
  const lines: string[] = [];
  return {
    rows,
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
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });

  it('never draws again a line removed locally - a history wipe or retention', async () => {
    const d = deps();
    await drawDepartureNotices(d.value, GROUP, [BOB]);
    d.rows.clear();

    await drawDepartureNotices(d.value, GROUP, [BOB]);

    expect(d.addMessageToChat).toHaveBeenCalledTimes(1);
  });

  it('remembers a line the signed notice already wrote, so removing it keeps it removed', async () => {
    const d = deps(['n-bob']);
    await drawDepartureNotices(d.value, GROUP, [BOB]);
    d.rows.clear();

    await drawDepartureNotices(d.value, GROUP, [BOB]);

    expect(d.addMessageToChat).not.toHaveBeenCalled();
  });

  it('still owes a line the store did not take - an unknown conversation buffers it', async () => {
    const d = deps();
    d.addMessageToChat.mockImplementationOnce(async () => {});

    await drawDepartureNotices(d.value, GROUP, [BOB]);
    await drawDepartureNotices(d.value, GROUP, [BOB]);

    expect(d.addMessageToChat).toHaveBeenCalledTimes(2);
  });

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
