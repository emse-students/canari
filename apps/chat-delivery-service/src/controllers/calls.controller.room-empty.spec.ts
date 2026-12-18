/// <reference types="jest" />

import { ForbiddenException, Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { CallsController } from './calls.controller';
import type { CallsService } from '../services/calls.service';

/**
 * `POST internal/calls/:roomId/room-empty` is call-service's statement that a group room emptied.
 * It is authenticated by `CALL_ROOM_SECRET` and speaks for ONE room and ONE purpose: a room token
 * (same secret, same `room_id` claim) must never end a ring.
 */
describe('CallsController - the relay states a room empty', () => {
  const ROOM = '11111111-1111-1111-1111-111111111111';
  const onRoomEmptyStated = jest.fn(async () => ({ notified: 3 }));
  const controller = new CallsController({ onRoomEmptyStated } as unknown as CallsService);
  const sign = (claims: Record<string, unknown>, secret = 'room-secret') =>
    `Bearer ${jwt.sign(claims, secret, { algorithm: 'HS256', expiresIn: '1m' })}`;

  beforeEach(() => {
    process.env.CALL_ROOM_SECRET = 'room-secret';
    onRoomEmptyStated.mockClear();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  it('ends the rings of the room its token names', async () => {
    const answer = await controller.roomEmpty(ROOM, sign({ room_id: ROOM, purpose: 'room-empty' }));
    expect(answer).toEqual({ notified: 3 });
    expect(onRoomEmptyStated).toHaveBeenCalledWith(ROOM);
  });

  it.each([
    ['no header', undefined],
    ['another secret', sign({ room_id: ROOM, purpose: 'room-empty' }, 'other')],
    ['a room token (no purpose)', sign({ room_id: ROOM, sub: 'u', group_id: 'g' })],
    [
      'another room',
      sign({ room_id: '22222222-2222-2222-2222-222222222222', purpose: 'room-empty' }),
    ],
    ['another purpose', sign({ room_id: ROOM, purpose: 'ring' })],
  ])('refuses %s and ends nothing', async (_name, header) => {
    await expect(controller.roomEmpty(ROOM, header)).rejects.toThrow(ForbiddenException);
    expect(onRoomEmptyStated).not.toHaveBeenCalled();
  });

  it('fails closed when the secret is not configured', async () => {
    const header = sign({ room_id: ROOM, purpose: 'room-empty' });
    delete process.env.CALL_ROOM_SECRET;
    await expect(controller.roomEmpty(ROOM, header)).rejects.toThrow(ForbiddenException);
    expect(onRoomEmptyStated).not.toHaveBeenCalled();
  });
});
