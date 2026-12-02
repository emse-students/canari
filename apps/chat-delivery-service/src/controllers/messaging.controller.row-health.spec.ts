/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { MessagingController } from './messaging.controller';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { MessagingService } from '../services/messaging.service';

/**
 * `POST /mls/row-health` - a client stating a rows-before-ratchet event: an episode of acks withheld
 * on unstored rows, or a poison row dropped. The line IS the measurement (its rate against the
 * population), so it is judged on two things: a reader can count it by device, platform and cause,
 * and no field of the body can forge a line of its own.
 */
describe('MessagingController - POST mls/row-health', () => {
  let controller: MessagingController;
  let warn: jest.SpyInstance;

  beforeEach(async () => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MessagingController],
      providers: [{ provide: MessagingService, useValue: {} as unknown as MessagingService }],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(MessagingController);
  });

  afterEach(() => warn.mockRestore());

  it('prints a withheld-ack episode with its reporter, platform, count and phase', () => {
    expect(
      controller.reportRowHealth('alice', 'web-alice-1', {
        kind: 'acks-withheld',
        phase: 'closed',
        count: 12,
        platform: 'web',
      })
    ).toEqual({ recorded: true });
    expect(warn).toHaveBeenCalledWith(
      '[ROW_HEALTH] kind=acks-withheld reporter=alice:web-alice-1 platform=web count=12 phase=closed'
    );
  });

  it('prints a poison row with its error name', () => {
    controller.reportRowHealth('alice', 'web-alice-1', {
      kind: 'poison-row',
      count: 1,
      errorName: 'DataCloneError',
      platform: 'tauri',
    });
    expect(warn).toHaveBeenCalledWith(
      '[ROW_HEALTH] kind=poison-row reporter=alice:web-alice-1 platform=tauri count=1 errorName=DataCloneError'
    );
  });

  it('a value outside an allowlist prints as invalid, and no field writes a line of its own', () => {
    controller.reportRowHealth('alice', 'web-alice-1', {
      kind: 'acks-withheld\n[INTEGRITY] forged',
      phase: 'opened\nx',
      count: -3,
      platform: 'mac',
    });
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('kind=invalid');
    expect(line).toContain('platform=invalid');
    expect(line).toContain('count=invalid');
    expect(line).not.toContain('\n');
  });
});
