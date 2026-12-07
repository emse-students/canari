import { describe, it, expect } from 'vitest';
import { onlineSessionUser } from './onlineSessionUser';

describe('onlineSessionUser (the layout gate for push and admin counts)', () => {
  it('is the account for a signed-in online session', () => {
    expect(onlineSessionUser({ isLoggedIn: true, userId: 'u1', isOfflineSession: false })).toBe(
      'u1'
    );
  });

  it('is off after an offline unlock, and on again once the session is promoted', () => {
    const session = { isLoggedIn: true, userId: 'u1', isOfflineSession: true };
    expect(onlineSessionUser(session)).toBeNull();
    session.isOfflineSession = false;
    expect(onlineSessionUser(session)).toBe('u1');
  });

  it('is off when signed out or without an account', () => {
    expect(
      onlineSessionUser({ isLoggedIn: false, userId: 'u1', isOfflineSession: false })
    ).toBeNull();
    expect(
      onlineSessionUser({ isLoggedIn: true, userId: null, isOfflineSession: false })
    ).toBeNull();
  });
});
