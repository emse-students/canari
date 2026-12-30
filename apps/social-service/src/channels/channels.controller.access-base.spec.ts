import { HttpException } from '@nestjs/common';
import { ChannelsController } from './channels.controller';

/** `PATCH :channelId/access` requires the revision the caller read: no baseless rewrite exists any more. */
describe('ChannelsController.updateChannelAccess base revision', () => {
  const update = jest.fn();
  const controller = new ChannelsController(
    { updateChannelAccess: update } as never,
    {} as never,
    {} as never
  );

  beforeEach(() => update.mockClear());

  it('refuses a body with no baseAccessRevision before the service runs', () => {
    expect(() =>
      controller.updateChannelAccess('U1', 'c1', { isPrivate: true, allowedUserIds: [] } as never)
    ).toThrow(HttpException);
    expect(update).not.toHaveBeenCalled();
  });

  it('passes the revision it was given to the service', () => {
    void controller.updateChannelAccess('U1', 'c1', {
      isPrivate: true,
      allowedUserIds: [],
      baseAccessRevision: 3,
    } as never);
    expect(update).toHaveBeenCalledWith('c1', 'u1', true, [], undefined, 3);
  });
});
