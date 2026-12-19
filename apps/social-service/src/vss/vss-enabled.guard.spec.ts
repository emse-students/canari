import { ExecutionContext, Logger, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { VssPublicController } from './vss-public.controller';
import { VssController } from './vss.controller';
import { VssEnabledGuard, isVssEnabled, isVssHost } from './vss-enabled.guard';

/** A request reaching the guard under the given `Host`. */
function on(host: string | undefined): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers: { host } }) }),
  } as unknown as ExecutionContext;
}

describe('the deploy lock of the reporting scheme', () => {
  const saved = process.env.VSS_ENABLED;
  const savedUrl = process.env.FRONTEND_URL;
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://canari.example, https://legacy.example';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.VSS_ENABLED;
    else process.env.VSS_ENABLED = saved;
    if (savedUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = savedUrl;
  });

  it.each([undefined, '', 'false', 'TRUE', '1'])('is OFF for %p', (value) => {
    if (value === undefined) delete process.env.VSS_ENABLED;
    else process.env.VSS_ENABLED = value;
    expect(isVssEnabled()).toBe(false);
    expect(() => new VssEnabledGuard().canActivate(on('canari.example'))).toThrow(
      NotFoundException
    );
  });

  it('opens on the exact word true, on the canonical name', () => {
    process.env.VSS_ENABLED = 'true';
    expect(new VssEnabledGuard().canActivate(on('canari.example'))).toBe(true);
    expect(new VssEnabledGuard().canActivate(on('Canari.Example'))).toBe(true);
  });

  it('answers every other name as if the scheme did not exist, the legacy one included', () => {
    process.env.VSS_ENABLED = 'true';
    // The refusal is PROVOKED here, so its debug line is asserted instead of printed.
    const logged = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    try {
      const hosts = ['legacy.example', 'canari.example:8443', 'evil.example', '', undefined];
      for (const host of hosts) {
        expect(isVssHost(host)).toBe(false);
        expect(() => new VssEnabledGuard().canActivate(on(host))).toThrow(NotFoundException);
      }
      expect(logged).toHaveBeenCalledTimes(hosts.length);
      expect(logged).toHaveBeenCalledWith('[VSS] refused: not the canonical name');
    } finally {
      logged.mockRestore();
    }
  });

  it('stands first on both controllers, and only an administrator creates a dispositif', () => {
    const guards = (target: object) => Reflect.getMetadata(GUARDS_METADATA, target) as unknown[];
    expect(guards(VssPublicController)).toEqual([VssEnabledGuard]);
    expect(guards(VssController)).toEqual([VssEnabledGuard, NginxAuthGuard]);
    const create = Object.getOwnPropertyDescriptor(VssController.prototype, 'create')?.value;
    expect(guards(create as object)).toEqual([GlobalAdminGuard]);
  });
});
