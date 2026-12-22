/// <reference types="jest" />

import { isSocketPath, socketCredentialOf } from './socket-credential';

describe('socketCredentialOf', () => {
  it('reads the ws cookie on a socket path', () => {
    expect(socketCredentialOf({ canari_ws_token: 'c' }, '/api/ws?device_id=d')).toBe('c');
  });

  it('falls back to the query token of the original URI', () => {
    expect(socketCredentialOf({}, '/api/ws?device_id=d&token=abc.def')).toBe('abc.def');
    expect(socketCredentialOf(undefined, '/api/mail/relay?token=t')).toBe('t');
  });

  it('prefers the cookie to the query, as the gateway does', () => {
    expect(socketCredentialOf({ canari_ws_token: 'c' }, '/api/ws?token=q')).toBe('c');
  });

  it('reads nothing off any other path', () => {
    expect(socketCredentialOf({ canari_ws_token: 'c' }, '/api/users/me?token=q')).toBeNull();
    expect(socketCredentialOf({ canari_ws_token: 'c' }, '/api/wsx')).toBeNull();
    expect(socketCredentialOf({ canari_ws_token: 'c' }, undefined)).toBeNull();
  });

  it('says null for an upgrade carrying nothing', () => {
    expect(socketCredentialOf({}, '/api/ws')).toBeNull();
    expect(socketCredentialOf({}, '/api/ws?token=')).toBeNull();
  });

  it('names the three upgrade paths', () => {
    for (const path of ['/api/ws', '/api/call', '/api/call/ws', '/api/mail/relay']) {
      expect(isSocketPath(path)).toBe(true);
    }
    expect(isSocketPath('/api/calls/initiate')).toBe(false);
  });
});
