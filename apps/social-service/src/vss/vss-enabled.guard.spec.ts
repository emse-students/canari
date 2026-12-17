import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { VssPublicController } from './vss-public.controller';
import { VssController } from './vss.controller';
import { VssEnabledGuard, isVssEnabled } from './vss-enabled.guard';

describe('the deploy lock of the reporting scheme', () => {
  const saved = process.env.VSS_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.VSS_ENABLED;
    else process.env.VSS_ENABLED = saved;
  });

  it.each([undefined, '', 'false', 'TRUE', '1'])('is OFF for %p', (value) => {
    if (value === undefined) delete process.env.VSS_ENABLED;
    else process.env.VSS_ENABLED = value;
    expect(isVssEnabled()).toBe(false);
    expect(() => new VssEnabledGuard().canActivate()).toThrow(NotFoundException);
  });

  it('opens on the exact word true', () => {
    process.env.VSS_ENABLED = 'true';
    expect(new VssEnabledGuard().canActivate()).toBe(true);
  });

  it('stands first on both controllers, and only an administrator creates a dispositif', () => {
    const guards = (target: object) => Reflect.getMetadata(GUARDS_METADATA, target) as unknown[];
    expect(guards(VssPublicController)).toEqual([VssEnabledGuard]);
    expect(guards(VssController)).toEqual([VssEnabledGuard, NginxAuthGuard]);
    const create = Object.getOwnPropertyDescriptor(VssController.prototype, 'create')?.value;
    expect(guards(create as object)).toEqual([GlobalAdminGuard]);
  });
});
