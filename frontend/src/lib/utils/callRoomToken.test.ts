import { describe, expect, it } from 'vitest';
import {
  RoomTokenModeUnsupportedError,
  RoomTokenUnreadableError,
  roomTokenMode,
  roomTokenSeats,
} from './callRoomToken';

/** A token shaped as chat-delivery signs it: header.payload.signature, base64url. */
function token(claims: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(claims)}.sig`;
}

describe('roomTokenSeats (WP-GC2)', () => {
  it('reads the seat cap of a group call', () => {
    expect(roomTokenSeats(token({ room_id: 'r', sub: 'u', group_id: 'g', max_seats: 4 }))).toBe(4);
  });

  it('answers null for a 1:1 call, whose token carries no claim', () => {
    expect(roomTokenSeats(token({ room_id: 'r', sub: 'u', group_id: 'g' }))).toBeNull();
  });

  it('refuses a token that is not a JWT, never guessing a kind', () => {
    expect(() => roomTokenSeats('rt-1')).toThrow(RoomTokenUnreadableError);
    expect(() => roomTokenSeats('a.%%%.c')).toThrow(RoomTokenUnreadableError);
    expect(() => roomTokenSeats(token({ max_seats: '4' }))).toThrow(RoomTokenUnreadableError);
  });
});

describe('roomTokenMode (WP-GC4 client)', () => {
  it('reads the relay when chat-delivery signed `mode: sfu`', () => {
    expect(roomTokenMode(token({ room_id: 'r', sub: 'u', max_seats: 8, mode: 'sfu' }))).toBe('sfu');
  });

  it('reads the Cloudflare relay when chat-delivery signed `mode: cloudflare`', () => {
    expect(roomTokenMode(token({ room_id: 'r', sub: 'u', max_seats: 8, mode: 'cloudflare' }))).toBe(
      'cloudflare'
    );
  });

  it('answers p2p for a token with no mode: the mesh, and every 1:1 call', () => {
    expect(roomTokenMode(token({ room_id: 'r', sub: 'u', max_seats: 4 }))).toBe('p2p');
    expect(roomTokenMode(token({ room_id: 'r', sub: 'u' }))).toBe('p2p');
    expect(roomTokenMode(token({ room_id: 'r', sub: 'u', max_seats: 4, mode: 'p2p' }))).toBe('p2p');
  });

  it('refuses a well-formed mode it does not speak with its own error, carrying the mode', () => {
    let caught: unknown;
    try {
      roomTokenMode(token({ max_seats: 8, mode: 'quic-relay' }));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RoomTokenModeUnsupportedError);
    expect(caught).not.toBeInstanceOf(RoomTokenUnreadableError);
    expect((caught as RoomTokenModeUnsupportedError).mode).toBe('quic-relay');
  });

  it('refuses a mode that is not a string, and a token it cannot read, never guessing a relay', () => {
    expect(() => roomTokenMode(token({ max_seats: 8, mode: 7 }))).toThrow(RoomTokenUnreadableError);
    expect(() => roomTokenMode('rt-1')).toThrow(RoomTokenUnreadableError);
  });
});
