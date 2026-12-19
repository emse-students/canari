import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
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

/**
 * `POST /users/internal/mail-sender` - the phone's background notice asks who the sender of ONE new mail
 * is, through chat-delivery (which proved the device by its push secret). It is the screen's lookup for
 * the same account (`mailSendersAnswer`), behind `INTERNAL_SECRET`, answering a member id or none.
 */
describe('POST /users/internal/mail-sender', () => {
  const SECRET = 'the-internal-secret';
  const ADDRESS = 'jane.doe@etu.emse.fr';
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = SECRET;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previous;
  });

  function makeController(
    mailMode: 'on' | 'off' = 'on',
    found: Record<string, string> | null = {}
  ) {
    const mailSendersOf = jest.fn().mockResolvedValue(found);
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
      { getConfig: jest.fn().mockResolvedValue({ mailMode }) } as unknown as PlatformService
    );
    return { controller, mailSendersOf };
  }

  it('refuses a missing or wrong secret before any lookup', async () => {
    const { controller, mailSendersOf } = makeController();
    await expect(
      controller.mailSenderForPush({ requesterId: 'u-1', address: ADDRESS }, undefined)
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.mailSenderForPush({ requesterId: 'u-1', address: ADDRESS }, 'wrong')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mailSendersOf).not.toHaveBeenCalled();
  });

  it('asks the SAME decision as the screen, for the account that asked, and answers the member id', async () => {
    const { controller, mailSendersOf } = makeController('on', { [ADDRESS]: 'member-9' });
    await expect(
      controller.mailSenderForPush({ requesterId: 'u-1', address: ADDRESS }, SECRET)
    ).resolves.toEqual({ userId: 'member-9' });
    expect(mailSendersOf).toHaveBeenCalledWith('u-1', [ADDRESS]);
  });

  it('answers none for no member (a block, the cohort boundary and a shared digest included), and unknown when it cannot tell', async () => {
    expect(
      await makeController('on', {}).controller.mailSenderForPush(
        { requesterId: 'u-1', address: ADDRESS },
        SECRET
      )
    ).toEqual({ userId: null });
    expect(
      await makeController('on', null).controller.mailSenderForPush(
        { requesterId: 'u-1', address: ADDRESS },
        SECRET
      )
    ).toEqual({ userId: null, unknown: true });
    const off = makeController('off');
    expect(
      await off.controller.mailSenderForPush({ requesterId: 'u-1', address: ADDRESS }, SECRET)
    ).toEqual({ userId: null, unknown: true });
    expect(off.mailSendersOf).not.toHaveBeenCalled();
  });

  it('an over-long address is no member, a non-string body is a 400, and no line names the address', async () => {
    const { controller, mailSendersOf } = makeController();
    const logs: string[] = [];
    for (const level of ['log', 'debug', 'warn'] as const) {
      jest
        .spyOn(
          (controller as unknown as { logger: Record<string, (m: string) => void> }).logger,
          level
        )
        .mockImplementation((m: string) => void logs.push(String(m)));
    }
    await expect(
      controller.mailSenderForPush(
        { requesterId: 'u-1', address: 'a'.repeat(MAX_MAIL_ADDRESS_LENGTH + 1) },
        SECRET
      )
    ).resolves.toEqual({ userId: null });
    await expect(
      controller.mailSenderForPush({ requesterId: 'u-1', address: 3 }, SECRET)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mailSendersOf).not.toHaveBeenCalled();
    await controller.mailSenderForPush({ requesterId: 'u-1', address: ADDRESS }, SECRET);
    expect(logs.join('\n')).not.toMatch(/jane|@etu/);
  });
});
