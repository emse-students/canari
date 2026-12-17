import {
  LIVE_LIST_CHANGED_EVENT,
  LIVE_LIST_FRAME_BATCH,
  signalLiveListChanged,
  signalLiveListToAccount,
} from './live-list-signal';
import { liveAudienceSql, liveListAudienceSql } from './live-announcer';

const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `u${i}` }));

describe('signalLiveListChanged', () => {
  it('sends one content-free frame to the accounts the list may carry the live for', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ broadcasterId: 'bob' }])
      .mockResolvedValueOnce(ids(3));
    const publishChannelEvent = jest.fn().mockResolvedValue(undefined);

    const told = await signalLiveListChanged({ query }, { publishChannelEvent }, 'live-1');

    expect(told).toBe(3);
    expect(query).toHaveBeenLastCalledWith(liveListAudienceSql(), ['bob', 'live-1']);
    expect(publishChannelEvent).toHaveBeenCalledTimes(1);
    expect(publishChannelEvent).toHaveBeenCalledWith(LIVE_LIST_CHANGED_EVENT, {}, [
      'u0',
      'u1',
      'u2',
    ]);
  });

  it('batches a large audience so no frame names more than the batch', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ broadcasterId: 'b' }])
      .mockResolvedValueOnce(ids(LIVE_LIST_FRAME_BATCH * 2 + 1));
    const publishChannelEvent = jest.fn().mockResolvedValue(undefined);

    await signalLiveListChanged({ query }, { publishChannelEvent }, 'l');

    expect(publishChannelEvent).toHaveBeenCalledTimes(3);
    expect(publishChannelEvent.mock.calls[2][2]).toHaveLength(1);
  });

  it('sends nothing when nobody else may see the live', async () => {
    const publishChannelEvent = jest.fn();
    const told = await signalLiveListChanged(
      {
        query: jest
          .fn()
          .mockResolvedValueOnce([{ broadcasterId: 'b' }])
          .mockResolvedValueOnce([]),
      },
      { publishChannelEvent },
      'l'
    );
    expect(told).toBe(0);
    expect(publishChannelEvent).not.toHaveBeenCalled();
  });

  it('sends nothing for a live that already ended', async () => {
    const publishChannelEvent = jest.fn();
    const query = jest.fn().mockResolvedValueOnce([]);
    expect(await signalLiveListChanged({ query }, { publishChannelEvent }, 'l')).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
    expect(publishChannelEvent).not.toHaveBeenCalled();
  });

  it('never throws: a failed audience read is reported, not raised', async () => {
    const publishChannelEvent = jest.fn();
    await expect(
      signalLiveListChanged(
        { query: jest.fn().mockRejectedValue(new Error('pool exhausted')) },
        { publishChannelEvent },
        'l'
      )
    ).resolves.toBe(0);
    expect(publishChannelEvent).not.toHaveBeenCalled();
  });

  it('names the list audience, which reads grants and is wider than the push one', () => {
    expect(liveListAudienceSql()).not.toBe(liveAudienceSql(true));
    expect(liveListAudienceSql()).toContain('SELECT u.id FROM users u');
    expect(liveListAudienceSql()).toContain('rg_grant');
    expect(liveAudienceSql(true)).not.toContain('rg_grant');
  });
});

describe('signalLiveListToAccount', () => {
  it('tells ONE account when the broadcaster has a live on air', async () => {
    const query = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const publishChannelEvent = jest.fn().mockResolvedValue(undefined);
    expect(await signalLiveListToAccount({ query }, { publishChannelEvent }, 'bob', 'alice')).toBe(
      true
    );
    expect(query.mock.calls[0][1]).toEqual(['alice']);
    expect(publishChannelEvent).toHaveBeenCalledWith(LIVE_LIST_CHANGED_EVENT, {}, ['bob']);
  });

  it('sends nothing when the broadcaster is not on air, and never throws', async () => {
    const publishChannelEvent = jest.fn();
    expect(
      await signalLiveListToAccount(
        { query: jest.fn().mockResolvedValue([]) },
        { publishChannelEvent },
        'bob',
        'alice'
      )
    ).toBe(false);
    expect(
      await signalLiveListToAccount(
        { query: jest.fn().mockRejectedValue(new Error('down')) },
        { publishChannelEvent },
        'bob',
        'alice'
      )
    ).toBe(false);
    expect(publishChannelEvent).not.toHaveBeenCalled();
  });
});
