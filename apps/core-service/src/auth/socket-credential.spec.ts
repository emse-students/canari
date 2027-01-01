import { socketCredentialsOf } from './socket-credential';

describe('socketCredentialsOf', () => {
  it('reads the cookie', () => {
    expect(socketCredentialsOf({ canari_ws_token: 'c' }, '/api/ws')).toEqual(['c']);
  });

  it('no longer reads a ?token= query: the sockets refuse it since 2026-12-31', () => {
    expect(socketCredentialsOf(undefined, '/api/ws?token=q')).toEqual([]);
  });

  it('returns both when a request carries a cookie and a ticket, so neither can hide the other', () => {
    expect(socketCredentialsOf({ canari_ws_token: 'c' }, '/api/ws?ticket=t')).toEqual(['c', 't']);
  });

  it('reads the ticket query of a native socket that sends a ticket instead of a token', () => {
    expect(socketCredentialsOf(undefined, '/api/ws?device_id=d&ticket=t')).toEqual(['t']);
  });

  it('carries nothing for a request with neither', () => {
    expect(socketCredentialsOf({}, '/api/ws')).toEqual([]);
    expect(socketCredentialsOf(undefined, undefined)).toEqual([]);
  });

  // nginx matches locations on the NORMALISED URI, the raw one is what X-Original-URI carries: none of
  // these may be told apart from the canonical path, or a suspended token walks through them.
  it.each([
    '/api//call?ticket=t',
    '/api/%63all?ticket=t',
    '/api/./call?ticket=t',
    '/api/x/../call?ticket=t',
    '/API/call?ticket=t',
    '/api/mail//relay?ticket=t',
    '/api/anything-at-all?ticket=t',
  ])('reads the query whatever the path looks like: %s', (uri) => {
    expect(socketCredentialsOf(undefined, uri)).toEqual(['t']);
  });

  it('takes the query from the first question mark, never from the path', () => {
    expect(socketCredentialsOf(undefined, '/api/a%3Fticket=bad/call?ticket=t')).toEqual(['t']);
  });
});
