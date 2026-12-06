import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { PlatformAdminController } from './platform-admin.controller';
import { AdminFlagJournalQueryDto } from '../users/dto/user.dto';
import type { PlatformService } from './platform.service';
import type { AnnouncementService } from './announcement.service';
import type { LydiaContractService } from './lydia-contract.service';

/**
 * The release action puts products on sale platform-wide, so the guard is asserted from the
 * metadata Nest itself reads rather than assumed from a decorator visible in a diff.
 */
describe('PlatformAdminController - release withheld products', () => {
  const GUARD_METADATA = '__guards__';

  function guardsOn(handler: keyof PlatformAdminController): unknown[] {
    const fn = (PlatformAdminController.prototype as unknown as Record<string, unknown>)[handler];
    return (Reflect.getMetadata(GUARD_METADATA, fn as object) as unknown[]) ?? [];
  }

  it('is for a global admin, behind NginxAuthGuard - like the settings PATCH beside it', () => {
    expect(guardsOn('releaseWithheldProducts')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
    expect(guardsOn('updateConfig')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
  });

  it('the setting journal is for a global admin, behind NginxAuthGuard', () => {
    expect(guardsOn('getConfigJournal')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
  });

  it('the retention-applied read and its "Renvoyer" are for a global admin, behind NginxAuthGuard', () => {
    expect(guardsOn('getRetentionApplied')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
    expect(guardsOn('resendRetentionNotice')).toEqual([NginxAuthGuard, GlobalAdminGuard]);
  });

  it('"Renvoyer" hands the normalised actor to the service', async () => {
    const platform = { resendRetentionNotice: jest.fn().mockResolvedValue({ state: 'applied' }) };
    const controller = new PlatformAdminController(
      platform as unknown as PlatformService,
      {} as AnnouncementService,
      {} as LydiaContractService
    );
    await expect(controller.resendRetentionNotice('  ADMIN-1  ')).resolves.toEqual({
      state: 'applied',
    });
    expect(platform.resendRetentionNotice).toHaveBeenCalledWith('admin-1');
  });

  it('hands the normalised actor to the service and answers its counts', async () => {
    const platform = {
      releaseWithheldProducts: jest.fn().mockResolvedValue({ released: 2, failed: 0 }),
    };
    const controller = new PlatformAdminController(
      platform as unknown as PlatformService,
      {} as AnnouncementService,
      {} as LydiaContractService
    );
    await expect(controller.releaseWithheldProducts('  ADMIN-1  ')).resolves.toEqual({
      released: 2,
      failed: 0,
    });
    expect(platform.releaseWithheldProducts).toHaveBeenCalledWith('admin-1');
  });
});

describe('PlatformAdminController - the setting journal query', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  it('types the query with the journal DTO, so the global pipe validates it', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      PlatformAdminController.prototype,
      'getConfigJournal'
    ) as unknown[];
    expect(types).toEqual([AdminFlagJournalQueryDto]);
  });

  it('refuses a repeated cursor (?cursor=a&cursor=b reaches Express as an array) with a 400', async () => {
    await expect(
      pipe.transform({ cursor: ['a', 'b'] }, { type: 'query', metatype: AdminFlagJournalQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
