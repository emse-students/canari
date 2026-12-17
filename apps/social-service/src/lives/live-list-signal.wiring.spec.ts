import 'reflect-metadata';
import { OPTIONAL_PROPERTY_DEPS_METADATA, PROPERTY_DEPS_METADATA } from '@nestjs/common/constants';
import { FollowRequestsService } from '../follows/follow-requests.service';
import { LiveListSignal } from './live-list-signal';

/** An acceptance tells the live card by PROPERTY injection: declared, and not optional, so Nest refuses to boot without it. */
describe('LiveListSignal wiring', () => {
  it('FollowRequestsService declares the signal as a required property dependency', () => {
    const deps: { key: string; type: unknown }[] =
      Reflect.getMetadata(PROPERTY_DEPS_METADATA, FollowRequestsService) ?? [];
    expect(deps).toContainEqual({ key: 'liveListSignal', type: LiveListSignal });
    const optional: string[] =
      Reflect.getMetadata(OPTIONAL_PROPERTY_DEPS_METADATA, FollowRequestsService) ?? [];
    expect(optional).not.toContain('liveListSignal');
  });
});
