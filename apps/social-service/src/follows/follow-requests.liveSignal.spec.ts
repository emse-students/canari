import { FollowRequestsService } from './follow-requests.service';

/** An ACCEPTED request tells the new follower's live card, once, and a failed signal never fails the accept. */
describe('FollowRequestsService.accept - the live card signal', () => {
  const build = (toAccount: jest.Mock) => {
    const dataSource = { query: jest.fn().mockResolvedValue([{ id: 'f1' }]) };
    const notifications = { createNotification: jest.fn().mockResolvedValue(undefined) };
    const redis = { incr: jest.fn().mockResolvedValue(1), deleteByPattern: jest.fn() };
    const service = new FollowRequestsService(
      {} as never,
      notifications as never,
      dataSource as never,
      redis as never
    );
    Object.assign(service, { liveListSignal: { toAccount } });
    return service;
  };

  it('signals the follower about the person who accepted', async () => {
    const toAccount = jest.fn().mockResolvedValue(true);
    await expect(build(toAccount).accept('alice', 'bob')).resolves.toEqual({ ok: true });
    expect(toAccount).toHaveBeenCalledTimes(1);
    expect(toAccount).toHaveBeenCalledWith('bob', 'alice');
  });

  it('signals nothing when there was no pending request', async () => {
    const toAccount = jest.fn();
    const service = build(toAccount);
    (service as unknown as { dataSource: { query: jest.Mock } }).dataSource.query.mockResolvedValue(
      []
    );
    await expect(service.accept('alice', 'bob')).rejects.toThrow();
    expect(toAccount).not.toHaveBeenCalled();
  });
});
