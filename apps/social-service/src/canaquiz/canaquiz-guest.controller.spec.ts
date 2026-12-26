import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizGuestController } from './canaquiz-guest.controller';
import { mintGuestToken } from './canaquiz-guest-token';

const SECRET = 'guest-controller-spec-secret';
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const GAME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

describe('CanaquizGuestController', () => {
  const previous = process.env.CANAQUIZ_GUEST_TOKEN_SECRET;
  beforeAll(() => {
    process.env.CANAQUIZ_GUEST_TOKEN_SECRET = SECRET;
  });
  afterAll(() => {
    process.env.CANAQUIZ_GUEST_TOKEN_SECRET = previous;
  });

  const build = () => {
    const service = {
      joinGuest: jest.fn().mockResolvedValue({ gameId: GAME, playerId: 'p1' }),
      stateFor: jest.fn().mockResolvedValue({}),
      answer: jest.fn().mockResolvedValue({}),
    };
    const clock = { now: () => NOW };
    return { service, controller: new CanaquizGuestController(service as never, clock as never) };
  };

  it('is behind the deploy lock only: there is no session to ask for', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CanaquizGuestController)).toEqual([
      CanaquizEnabledGuard,
    ]);
  });

  it('mints a pass on join, keyed on the visitor network, and the pass opens its own game', async () => {
    const { service, controller } = build();
    const joined = await controller.join(
      { headers: { 'x-real-ip': '1.2.3.4' } },
      {
        code: '123456',
        pseudonym: 'Zed',
        character: { skin: 1 },
      }
    );
    expect(service.joinGuest).toHaveBeenCalledWith('123456', 'Zed', '1.2.3.4', { skin: 1 });
    await controller.state(`Bearer ${joined.token}`, GAME);
    expect(service.stateFor).toHaveBeenCalledWith(GAME, { guestPlayerId: 'p1' });
    await controller.answer(`Bearer ${joined.token}`, GAME, {
      questionIndex: 0,
      answer: { value: true },
    });
    expect(service.answer).toHaveBeenCalledWith(GAME, { guestPlayerId: 'p1' }, 0, { value: true });
  });

  it('answers one 401 for a missing pass, a forged one and a pass of another game', async () => {
    const { service, controller } = build();
    const valid = mintGuestToken({ gameId: GAME, playerId: 'p1' }, SECRET, NOW, 3600_000);
    const expired = mintGuestToken(
      { gameId: GAME, playerId: 'p1' },
      SECRET,
      NOW - 7200_000,
      3600_000
    );
    const forged = mintGuestToken({ gameId: GAME, playerId: 'p1' }, 'other', NOW, 3600_000);
    for (const header of [undefined, 'Basic abc', `Bearer ${forged}`, `Bearer ${expired}`]) {
      expect(() => controller.state(header, GAME)).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({ code: 'CANAQUIZ_GUEST_TOKEN_INVALID' }),
        })
      );
    }
    expect(() => controller.state(`Bearer ${valid}`, OTHER)).toThrow(
      expect.objectContaining({ status: 401 })
    );
    expect(service.stateFor).not.toHaveBeenCalled();
  });
});
