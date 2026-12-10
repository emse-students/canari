import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  UsersController,
  MAIL_SENDERS_LIMIT_PER_MINUTE,
  MAX_MAIL_ADDRESS_LENGTH,
  MAX_MAIL_SENDERS,
} from './users.controller';
import type { UsersService } from './users.service';
import type { PlatformService } from '../platform/platform.service';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';

/**
 * `POST /users/mail-senders` - the route's own half: the body's shape and its bound, a refusal and
 * never a truncation, an over-long address answered as no member (docs/wiki/mail-client.md, D13).
 * The decision is `UsersService.mailSendersOf`, covered in `users.service.spec.ts`.
 */
describe('POST /users/mail-senders', () => {
  function makeController(mailMode: 'on' | 'off' = 'on') {
    const mailSendersOf = jest.fn().mockResolvedValue({ 'jane.doe@etu.emse.fr': 'u1' });
    const getConfig = jest.fn().mockResolvedValue({ mailMode });
    const controller = new UsersController(
      { mailSendersOf } as unknown as UsersService,
      ...(Array.from({ length: 8 }, () => ({})) as [
        never,
        never,
        never,
        never,
        never,
        never,
        never,
        never,
      ]),
      { getConfig } as unknown as PlatformService
    );
    return { controller, mailSendersOf };
  }

  it('says its outcome once, as counts, never an address or an id', async () => {
    const { controller } = makeController();
    const log = jest.spyOn(
      (controller as unknown as { logger: { log: (m: string) => void } }).logger,
      'log'
    );
    await controller.mailSenders(
      { addresses: ['jane.doe@etu.emse.fr', 'nobody@etu.emse.fr'] },
      'requester-0000-1111'
    );
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain('asked 2, matched 1, unmatched 1');
    expect(line).not.toMatch(/@|u1[^0-9]|jane/);
  });

  it('counts a repeated address once, so the unmatched count is never negative', async () => {
    const { controller } = makeController();
    const log = jest.spyOn(
      (controller as unknown as { logger: { log: (m: string) => void } }).logger,
      'log'
    );
    await controller.mailSenders(
      {
        addresses: ['jane.doe@etu.emse.fr', 'Jane.Doe@etu.emse.fr', 'jane.doe@etu.emse.fr'],
      },
      'requester-0000-1111'
    );
    expect(String(log.mock.calls[0][0])).toContain('asked 1, matched 1, unmatched 0');
  });

  it('equals libs/contracts/mail-senders.json, the bounds the client is held to as well', () => {
    const contract = JSON.parse(
      readFileSync(join(__dirname, '../../../../libs/contracts/mail-senders.json'), 'utf8')
    ) as { maxAddressesPerRequest: number; maxAddressLength: number };
    expect(MAX_MAIL_SENDERS).toBe(contract.maxAddressesPerRequest);
    expect(MAX_MAIL_ADDRESS_LENGTH).toBe(contract.maxAddressLength);
  });

  it('is authenticated and throttled per ACCOUNT, never per campus address', () => {
    const route = Object.getOwnPropertyDescriptor(UsersController.prototype, 'mailSenders')
      ?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, route)).toEqual([
      NginxAuthGuard,
      AccountThrottlerGuard,
    ]);
    // `@Throttle({ default: ... })` writes `THROTTLER:LIMIT` / `THROTTLER:TTL` + the throttler name.
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', route)).toBe(
      MAIL_SENDERS_LIMIT_PER_MINUTE
    );
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', route)).toBe(60_000);
  });

  it('hands the addresses to the service and answers its matches', async () => {
    const { controller, mailSendersOf } = makeController();
    await expect(
      controller.mailSenders({ addresses: ['jane.doe@etu.emse.fr'] }, 'me')
    ).resolves.toEqual({ senders: { 'jane.doe@etu.emse.fr': 'u1' } });
    expect(mailSendersOf).toHaveBeenCalledWith('me', ['jane.doe@etu.emse.fr']);
  });

  it('answers `unknown` while mail_mode is not on, and reads no address (register C33)', async () => {
    const { controller, mailSendersOf } = makeController('off');
    await expect(
      controller.mailSenders({ addresses: ['jane.doe@etu.emse.fr'] }, 'me')
    ).resolves.toEqual({ senders: {}, unknown: true });
    expect(mailSendersOf).not.toHaveBeenCalled();
  });

  it('answers `unknown` when the service cannot tell (no digest key), never an empty match', async () => {
    const { controller, mailSendersOf } = makeController();
    mailSendersOf.mockResolvedValueOnce(null);
    await expect(
      controller.mailSenders({ addresses: ['jane.doe@etu.emse.fr'] }, 'me')
    ).resolves.toEqual({ senders: {}, unknown: true });
  });

  it('refuses a body that is not a list of strings', async () => {
    const { controller, mailSendersOf } = makeController();
    for (const addresses of [undefined, 'a@etu.emse.fr', [1], [{}]]) {
      await expect(controller.mailSenders({ addresses }, 'me')).rejects.toBeInstanceOf(
        BadRequestException
      );
    }
    expect(mailSendersOf).not.toHaveBeenCalled();
  });

  it('answers an over-long address as no member, and the rest of the screen still', async () => {
    const { controller, mailSendersOf } = makeController();
    const long = `${'x'.repeat(MAX_MAIL_ADDRESS_LENGTH - 'etu.emse.fr'.length)}@etu.emse.fr`;
    expect(long.length).toBe(MAX_MAIL_ADDRESS_LENGTH + 1);
    const atBound = `${'y'.repeat(MAX_MAIL_ADDRESS_LENGTH - 1 - 'etu.emse.fr'.length)}@etu.emse.fr`;
    await expect(
      controller.mailSenders({ addresses: [long, 'jane.doe@etu.emse.fr', atBound] }, 'me')
    ).resolves.toEqual({ senders: { 'jane.doe@etu.emse.fr': 'u1' } });
    expect(mailSendersOf).toHaveBeenCalledWith('me', ['jane.doe@etu.emse.fr', atBound]);
  });

  it('refuses more than the bound rather than truncating', async () => {
    const { controller, mailSendersOf } = makeController();
    const addresses = Array.from({ length: MAX_MAIL_SENDERS + 1 }, (_, i) => `a${i}@etu.emse.fr`);
    await expect(controller.mailSenders({ addresses }, 'me')).rejects.toThrow('too many addresses');
    expect(mailSendersOf).not.toHaveBeenCalled();
  });
});
