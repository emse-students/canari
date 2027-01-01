import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { ChannelsController } from './channels.controller';

/** The bulk key-group read fans out to every community and to chat-delivery: throttled per user. */
describe('ChannelsController.listKeyGroupReads', () => {
  it('is guarded by the auth and the per-user throttle guards', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      ChannelsController.prototype.listKeyGroupReads
    );
    expect(guards).toEqual([NginxAuthGuard, UserResourceThrottlerGuard]);
  });
});
