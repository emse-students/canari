import { BadRequestException } from '@nestjs/common';
import { UsersController, MAX_MAIL_SENDERS } from './users.controller';
import type { UsersService } from './users.service';

/**
 * `POST /users/mail-senders` - the route's own half: the body's shape and its bound, a refusal and
 * never a truncation (docs/wiki/mail-client.md, D13). The decision is `UsersService.mailSendersOf`,
 * covered in `users.service.spec.ts`.
 */
describe('POST /users/mail-senders', () => {
  function makeController() {
    const mailSendersOf = jest.fn().mockResolvedValue({ 'jane.doe@etu.emse.fr': 'u1' });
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
      ])
    );
    return { controller, mailSendersOf };
  }

  it('hands the addresses to the service and answers its matches', async () => {
    const { controller, mailSendersOf } = makeController();
    await expect(
      controller.mailSenders({ addresses: ['jane.doe@etu.emse.fr'] }, 'me')
    ).resolves.toEqual({ senders: { 'jane.doe@etu.emse.fr': 'u1' } });
    expect(mailSendersOf).toHaveBeenCalledWith('me', ['jane.doe@etu.emse.fr']);
  });

  it('refuses a body that is not a list of strings', async () => {
    const { controller, mailSendersOf } = makeController();
    for (const addresses of [undefined, 'a@etu.emse.fr', [1], [{}], ['x'.repeat(321)]]) {
      await expect(controller.mailSenders({ addresses }, 'me')).rejects.toBeInstanceOf(
        BadRequestException
      );
    }
    expect(mailSendersOf).not.toHaveBeenCalled();
  });

  it('refuses more than the bound rather than truncating', async () => {
    const { controller, mailSendersOf } = makeController();
    const addresses = Array.from({ length: MAX_MAIL_SENDERS + 1 }, (_, i) => `a${i}@etu.emse.fr`);
    await expect(controller.mailSenders({ addresses }, 'me')).rejects.toThrow('too many addresses');
    expect(mailSendersOf).not.toHaveBeenCalled();
  });
});
