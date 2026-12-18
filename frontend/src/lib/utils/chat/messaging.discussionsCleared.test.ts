import { describe, expect, it, vi } from 'vitest';

const enqueueOutboxMessage = vi.fn();
vi.mock('./outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./outbox')>()),
  enqueueOutboxMessage: (...a: unknown[]) => enqueueOutboxMessage(...a),
}));

import { sendDiscussionsCleared } from './messaging';
import { decodeAppMessage } from '$lib/proto/codec';

describe('sendDiscussionsCleared', () => {
  it('queues ONE silent control frame on the self thread carrying every cleared row', async () => {
    enqueueOutboxMessage.mockReset().mockResolvedValue(undefined);

    const sent = await sendDiscussionsCleared('self1', [
      { c: 'g1', upTo: 2000 },
      { c: 'g2', upTo: 3000 },
    ]);

    expect(sent).toBe(true);
    expect(enqueueOutboxMessage).toHaveBeenCalledTimes(1);
    const entry = enqueueOutboxMessage.mock.calls[0][0];
    expect(entry.conversationId).toBe('self1');
    expect(entry.kind).toBe('control');
    const system = decodeAppMessage(entry.controlProto)?.system;
    expect(system?.event).toBe('discussions_cleared');
    expect(JSON.parse(system?.data ?? '')).toEqual({
      marks: [
        { c: 'g1', upTo: 2000 },
        { c: 'g2', upTo: 3000 },
      ],
    });
  });

  it('queues nothing when no row was cleared', async () => {
    enqueueOutboxMessage.mockReset();
    expect(await sendDiscussionsCleared('self1', [])).toBe(false);
    expect(enqueueOutboxMessage).not.toHaveBeenCalled();
  });
});
